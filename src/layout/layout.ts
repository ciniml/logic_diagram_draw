/**
 * elkjs による自動レイアウト。
 * 中立ネットリストモデルのモジュール 1 つを、描画用のジオメトリへ変換する。
 *
 * 展開表示(expandedKeys)を指定すると、下位モジュールのセルをコンテナ化して
 * 内部のセル・配線を ELK の階層レイアウト(INCLUDE_CHILDREN)で図中に展開する。
 */

// メインエントリ('elkjs')は Node 用 web-worker を require するため、ブラウザ同梱版を使う
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs';
import type { BitId, Cell, Module } from '../netlist/model';
import { extractEdges, type Endpoint } from '../netlist/connectivity';
import {
  createSymbolContext,
  resolveSymbol,
  resolveSymbolFor,
  type SymbolContext,
  type SymbolDef,
} from '../symbols/symbols';

export interface LaidOutPort {
  name: string;
  /** ノード左上からの相対座標 */
  x: number;
  y: number;
  side: 'west' | 'east';
}

export interface LaidOutNode {
  id: string;
  /**
   * スタイル文書のキー。セル: インスタンス名、境界ポート: "port:<名前>"、
   * 展開表示の内部ノード: "<インスタンス名>/<内部セル名>"
   */
  key: string;
  kind: 'cell' | 'modulePortIn' | 'modulePortOut';
  /** インスタンス名 or ポート名 */
  name: string;
  /** セル種別(kind === 'cell' のみ) */
  cellType?: string;
  /** 割り付けられたシンボル(なければ箱で描画) */
  symbol?: SymbolDef;
  /** 展開表示のコンテナ(内部を図中に展開している) */
  expanded?: boolean;
  /** 展開されたコンテナの内部ノード(表示専用) */
  inner?: boolean;
  /** 箱の中央ラベル */
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ports: LaidOutPort[];
}

export interface Point {
  x: number;
  y: number;
}

/** エッジ端点のノード参照(ドラッグ追従に使う)。port は境界ポートノードでは null */
export interface EdgeNodeRef {
  nodeKey: string;
  port: string | null;
}

export interface LaidOutEdge {
  id: string;
  /** 折れ線(セクションごと) */
  sections: Point[][];
  /** バス幅 */
  bitWidth: number;
  netName?: string;
  from: EdgeNodeRef;
  to: EdgeNodeRef;
}

export interface LaidOutDiagram {
  width: number;
  height: number;
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
}

/** 階層展開の指定 */
export interface ExpandOptions {
  /** モジュール名 → 定義(展開対象の解決に使う) */
  modules: Record<string, Module>;
  /** 展開するセルのスタイルキー(トップレベルのインスタンス名) */
  expandedKeys: ReadonlySet<string>;
}

const PORT_PITCH = 16;
const CHAR_W = 7.5;

const nodeId = (cell: string) => `c:${cell}`;
const boundaryId = (port: string) => `p:${port}`;
const portId = (cell: string, port: string) => `c:${cell}:${port}`;

const endpointRef = (ep: Endpoint): { node: string; port: string } =>
  ep.cell !== undefined
    ? { node: nodeId(ep.cell), port: portId(ep.cell, ep.port) }
    : { node: boundaryId(ep.port), port: `${boundaryId(ep.port)}:pin` };

export const styleKeyOfCell = (cellName: string) => cellName;
export const styleKeyOfModulePort = (portName: string) => `port:${portName}`;

interface EdgeMeta {
  bits: BitId[];
  netName?: string;
  from: EdgeNodeRef;
  to: EdgeNodeRef;
}

interface NodeMeta {
  kind: 'cell' | 'boundary' | 'container';
  key: string;
  name: string;
  cellType?: string;
  symbol?: SymbolDef;
  label: string;
  portDirection?: 'input' | 'output' | 'inout' | 'unknown';
  inner?: boolean;
}

/**
 * @param positions スタイル文書に保存されたノード座標(キー: styleKeyOf*)。
 *   指定があると ELK の interactive モードで既存配置を尊重したレイアウトになる。
 * @param expand 階層展開の指定(省略時は展開なし)
 */
export const layoutModule = async (
  module: Module,
  positions?: Record<string, { x: number; y: number }>,
  symbolCtx: SymbolContext = createSymbolContext(),
  expand?: ExpandOptions,
): Promise<LaidOutDiagram> => {
  const elk = new ELK();
  // セル名に ':' 等が含まれても安全に引けるよう、ID → メタ情報の対応を持つ
  const portNameById = new Map<string, string>();
  const nodeMetaById = new Map<string, NodeMeta>();
  const edgeMetaById = new Map<string, EdgeMeta>();

  /** シンボル or 箱の ElkNode を作る(トップレベル・展開内部で共用) */
  const buildPlainCell = (
    cell: Cell,
    ids: { node: string; port: (portName: string) => string },
    styleKey: string,
  ): ElkNode => {
    const symbolDef = resolveSymbolFor(
      symbolCtx,
      styleKey,
      cell.type,
      cell.ports.map((p) => p.name),
    );
    nodeMetaById.set(ids.node, {
      kind: 'cell',
      key: styleKey,
      name: cell.name,
      cellType: cell.type,
      symbol: symbolDef ?? undefined,
      label: resolveSymbol(cell.type).label,
    });

    if (symbolDef) {
      // シンボルあり: サイズ・ピン座標をシンボル定義に固定する
      const ports: ElkPort[] = symbolDef.pins.map((pin) => {
        const id = ids.port(pin.name);
        portNameById.set(id, pin.name);
        return { id, x: pin.x - 1, y: pin.y - 1, width: 2, height: 2 };
      });
      return {
        id: ids.node,
        width: symbolDef.width,
        height: symbolDef.height,
        ports,
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      };
    }

    const inputs = cell.ports.filter((p) => p.direction !== 'output');
    const outputs = cell.ports.filter((p) => p.direction === 'output');
    const maxPortNameLen = Math.max(0, ...cell.ports.map((p) => p.name.length));
    const width = Math.max(
      70,
      resolveSymbol(cell.type).label.length * CHAR_W + 24,
      maxPortNameLen * 2 * CHAR_W * 0.75 + 30,
    );
    const height = Math.max(40, Math.max(inputs.length, outputs.length) * PORT_PITCH + 16);
    const ports: ElkPort[] = cell.ports.map((p) => {
      const id = ids.port(p.name);
      portNameById.set(id, p.name);
      return {
        id,
        width: 2,
        height: 2,
        layoutOptions: { 'elk.port.side': p.direction === 'output' ? 'EAST' : 'WEST' },
      };
    });
    return {
      id: ids.node,
      width,
      height,
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE' },
    };
  };

  /** 展開表示: 下位モジュールの中身を持つコンテナ ElkNode を作る */
  const buildExpandedCell = (cell: Cell, childModule: Module): ElkNode => {
    const containerKey = styleKeyOfCell(cell.name);
    const innerNodeId = (inner: string) => `c:${cell.name}/${inner}`;
    const innerPortId = (inner: string, port: string) => `c:${cell.name}/${inner}:${port}`;

    nodeMetaById.set(nodeId(cell.name), {
      kind: 'container',
      key: containerKey,
      name: cell.name,
      cellType: cell.type,
      label: cell.type,
    });

    const ports: ElkPort[] = cell.ports.map((p) => {
      const id = portId(cell.name, p.name);
      portNameById.set(id, p.name);
      return {
        id,
        width: 2,
        height: 2,
        layoutOptions: { 'elk.port.side': p.direction === 'output' ? 'EAST' : 'WEST' },
      };
    });

    const children = childModule.cells.map((inner) =>
      buildPlainCell(
        inner,
        { node: innerNodeId(inner.name), port: (p) => innerPortId(inner.name, p) },
        `${containerKey}/${inner.name}`,
      ),
    );
    for (const inner of childModule.cells) {
      const meta = nodeMetaById.get(innerNodeId(inner.name))!;
      meta.inner = true;
    }

    const innerEdges: ElkExtendedEdge[] = extractEdges(childModule).map((e) => {
      const id = `${cell.name}/${e.id}`;
      const epPort = (ep: Endpoint) =>
        ep.cell !== undefined ? innerPortId(ep.cell, ep.port) : portId(cell.name, ep.port);
      const epRef = (ep: Endpoint): EdgeNodeRef =>
        ep.cell !== undefined
          ? { nodeKey: `${containerKey}/${ep.cell}`, port: ep.port }
          : { nodeKey: containerKey, port: ep.port };
      edgeMetaById.set(id, {
        bits: e.bits,
        // 親モジュールのネット名と衝突しないようインスタンス名を前置する
        netName: e.netName !== undefined ? `${cell.name}/${e.netName}` : undefined,
        from: epRef(e.from),
        to: epRef(e.to),
      });
      return { id, sources: [epPort(e.from)], targets: [epPort(e.to)] };
    });

    return {
      id: nodeId(cell.name),
      ports,
      children,
      edges: innerEdges,
      layoutOptions: {
        'elk.portConstraints': 'FIXED_SIDE',
        'elk.padding': '[top=30,left=14,bottom=14,right=14]',
      },
    };
  };

  const children: ElkNode[] = [];
  for (const cell of module.cells) {
    const key = styleKeyOfCell(cell.name);
    const childModule = expand?.expandedKeys.has(key) ? expand.modules[cell.type] : undefined;
    const node = childModule
      ? buildExpandedCell(cell, childModule)
      : buildPlainCell(cell, { node: nodeId(cell.name), port: (p) => portId(cell.name, p) }, key);
    children.push({ ...node, ...(positions?.[key] ?? {}) });
  }

  for (const port of module.ports) {
    const width = Math.max(30, port.name.length * CHAR_W + 16);
    nodeMetaById.set(boundaryId(port.name), {
      kind: 'boundary',
      key: styleKeyOfModulePort(port.name),
      name: port.name,
      label: port.name,
      portDirection: port.direction,
    });
    children.push({
      id: boundaryId(port.name),
      width,
      height: 22,
      ports: [
        {
          id: `${boundaryId(port.name)}:pin`,
          width: 2,
          height: 2,
          layoutOptions: {
            'elk.port.side': port.direction === 'output' ? 'WEST' : 'EAST',
          },
        },
      ],
      ...(positions?.[styleKeyOfModulePort(port.name)] ?? {}),
      layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE' },
    });
  }

  const epToNodeRef = (ep: Endpoint): EdgeNodeRef =>
    ep.cell !== undefined
      ? { nodeKey: styleKeyOfCell(ep.cell), port: ep.port }
      : { nodeKey: styleKeyOfModulePort(ep.port), port: null };

  const elkEdges: ElkExtendedEdge[] = extractEdges(module).map((e) => {
    edgeMetaById.set(e.id, {
      bits: e.bits,
      netName: e.netName,
      from: epToNodeRef(e.from),
      to: epToNodeRef(e.to),
    });
    return { id: e.id, sources: [endpointRef(e.from).port], targets: [endpointRef(e.to).port] };
  });

  // 保存座標がある場合は interactive モードで既存配置(順序・相対位置)を尊重する
  const hasPositions = positions !== undefined && Object.keys(positions).length > 0;
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.spacing.nodeNode': '25',
      'elk.layered.spacing.nodeNodeBetweenLayers': '45',
      'elk.spacing.edgeNode': '12',
      'elk.spacing.edgeEdge': '8',
      'elk.padding': '[top=20,left=20,bottom=20,right=20]',
      ...(hasPositions
        ? {
            'elk.layered.cycleBreaking.strategy': 'INTERACTIVE',
            'elk.layered.layering.strategy': 'INTERACTIVE',
            'elk.layered.crossingMinimization.strategy': 'INTERACTIVE',
            'elk.layered.nodePlacement.strategy': 'INTERACTIVE',
            'elk.separateConnectedComponents': 'false',
          }
        : {}),
    },
    children,
    edges: elkEdges,
  };

  const result = await elk.layout(graph);

  const nodes: LaidOutNode[] = [];
  const laidOutEdges: LaidOutEdge[] = [];

  const convertEdges = (elkNode: ElkNode, ox: number, oy: number) => {
    for (const e of elkNode.edges ?? []) {
      const meta = edgeMetaById.get(e.id);
      if (!meta) continue;
      laidOutEdges.push({
        id: e.id,
        sections: (e.sections ?? []).map((s) =>
          [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => ({
            x: p.x + ox,
            y: p.y + oy,
          })),
        ),
        bitWidth: meta.bits.length,
        netName: meta.netName,
        from: meta.from,
        to: meta.to,
      });
    }
  };

  const walk = (n: ElkNode, ox: number, oy: number) => {
    const meta = nodeMetaById.get(n.id);
    if (!meta) return;
    const x = (n.x ?? 0) + ox;
    const y = (n.y ?? 0) + oy;
    // ELK のポート座標は矩形の左上なので、中心へ補正して返す
    const ports: LaidOutPort[] = (n.ports ?? []).map((p) => ({
      name: portNameById.get(p.id!) ?? '',
      x: (p.x ?? 0) + (p.width ?? 0) / 2,
      y: (p.y ?? 0) + (p.height ?? 0) / 2,
      side: (p.x ?? 0) < (n.width ?? 0) / 2 ? ('west' as const) : ('east' as const),
    }));
    const base = { x, y, width: n.width ?? 0, height: n.height ?? 0, ports };

    if (meta.kind === 'boundary') {
      nodes.push({
        ...base,
        id: n.id,
        key: meta.key,
        kind: meta.portDirection === 'output' ? 'modulePortOut' : 'modulePortIn',
        name: meta.name,
        label: meta.label,
        ports: [],
      });
      return;
    }
    nodes.push({
      ...base,
      id: n.id,
      key: meta.key,
      kind: 'cell',
      name: meta.name,
      cellType: meta.cellType,
      symbol: meta.symbol,
      expanded: meta.kind === 'container' || undefined,
      inner: meta.inner,
      label: meta.label,
    });
    // コンテナ内の子・エッジは座標がコンテナ相対なので絶対座標へ直す
    convertEdges(n, x, y);
    for (const c of n.children ?? []) walk(c, x, y);
  };

  convertEdges(result, 0, 0);
  for (const c of result.children ?? []) walk(c, 0, 0);

  return {
    width: result.width ?? 0,
    height: result.height ?? 0,
    nodes,
    edges: laidOutEdges,
  };
};
