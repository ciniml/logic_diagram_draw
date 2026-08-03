/**
 * elkjs による自動レイアウト。
 * 中立ネットリストモデルのモジュール 1 つを、描画用のジオメトリへ変換する。
 *
 * 将来: スタイルファイルに保存された座標を ELK の interactive モードに渡し、
 * 既存配置を保ったまま新規セルのみ自動配置する。
 */

// メインエントリ('elkjs')は Node 用 web-worker を require するため、ブラウザ同梱版を使う
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs';
import type { Module } from '../netlist/model';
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
  /** スタイル文書のキー(セル: インスタンス名、境界ポート: "port:<名前>") */
  key: string;
  kind: 'cell' | 'modulePortIn' | 'modulePortOut';
  /** インスタンス名 or ポート名 */
  name: string;
  /** セル種別(kind === 'cell' のみ) */
  cellType?: string;
  /** 割り付けられたシンボル(なければ箱で描画) */
  symbol?: SymbolDef;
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

/**
 * @param positions スタイル文書に保存されたノード座標(キー: styleKeyOf*)。
 *   指定があると ELK の interactive モードで既存配置を尊重したレイアウトになる。
 */
export const layoutModule = async (
  module: Module,
  positions?: Record<string, { x: number; y: number }>,
  symbolCtx: SymbolContext = createSymbolContext(),
): Promise<LaidOutDiagram> => {
  const elk = new ELK();
  const children: ElkNode[] = [];
  // セル名に ':' 等が含まれても安全に引けるよう、ID → ポート名の対応を持つ
  const portNameById = new Map<string, string>();

  for (const cell of module.cells) {
    const symbolDef = resolveSymbolFor(
      symbolCtx,
      styleKeyOfCell(cell.name),
      cell.type,
      cell.ports.map((p) => p.name),
    );

    if (symbolDef) {
      // シンボルあり: サイズ・ピン座標をシンボル定義に固定する
      const ports: ElkPort[] = symbolDef.pins.map((pin) => {
        const id = portId(cell.name, pin.name);
        portNameById.set(id, pin.name);
        return { id, x: pin.x - 1, y: pin.y - 1, width: 2, height: 2 };
      });
      children.push({
        id: nodeId(cell.name),
        width: symbolDef.width,
        height: symbolDef.height,
        ports,
        ...(positions?.[styleKeyOfCell(cell.name)] ?? {}),
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      });
      continue;
    }

    const inputs = cell.ports.filter((p) => p.direction !== 'output');
    const outputs = cell.ports.filter((p) => p.direction === 'output');
    const symbol = resolveSymbol(cell.type);

    const maxPortNameLen = Math.max(0, ...cell.ports.map((p) => p.name.length));
    const width = Math.max(
      70,
      symbol.label.length * CHAR_W + 24,
      maxPortNameLen * 2 * CHAR_W * 0.75 + 30,
    );
    const height = Math.max(40, Math.max(inputs.length, outputs.length) * PORT_PITCH + 16);

    const ports: ElkPort[] = cell.ports.map((p) => {
      const id = portId(cell.name, p.name);
      portNameById.set(id, p.name);
      return {
        id,
        width: 2,
        height: 2,
        layoutOptions: {
          'elk.port.side': p.direction === 'output' ? 'EAST' : 'WEST',
        },
      };
    });

    children.push({
      id: nodeId(cell.name),
      width,
      height,
      ports,
      ...(positions?.[styleKeyOfCell(cell.name)] ?? {}),
      layoutOptions: { 'elk.portConstraints': 'FIXED_SIDE' },
    });
  }

  for (const port of module.ports) {
    const width = Math.max(30, port.name.length * CHAR_W + 16);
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

  const edges = extractEdges(module);
  const elkEdges: ElkExtendedEdge[] = edges.map((e) => ({
    id: e.id,
    sources: [endpointRef(e.from).port],
    targets: [endpointRef(e.to).port],
  }));

  // 保存座標がある場合は interactive モードで既存配置(順序・相対位置)を尊重する
  const hasPositions = positions !== undefined && Object.keys(positions).length > 0;
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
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

  const cellByNodeId = new Map(module.cells.map((c) => [nodeId(c.name), c]));
  const portByBoundaryId = new Map(module.ports.map((p) => [boundaryId(p.name), p]));

  const nodes: LaidOutNode[] = (result.children ?? []).map((n) => {
    // ELK のポート座標は矩形の左上なので、中心へ補正して返す
    const ports: LaidOutPort[] = (n.ports ?? []).map((p) => ({
      name: portNameById.get(p.id!) ?? '',
      x: (p.x ?? 0) + (p.width ?? 0) / 2,
      y: (p.y ?? 0) + (p.height ?? 0) / 2,
      side: (p.x ?? 0) < (n.width ?? 0) / 2 ? ('west' as const) : ('east' as const),
    }));
    const base = { x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0, ports };

    const cell = cellByNodeId.get(n.id);
    if (cell) {
      const symbol = resolveSymbol(cell.type);
      return {
        ...base,
        id: n.id,
        key: styleKeyOfCell(cell.name),
        kind: 'cell' as const,
        name: cell.name,
        cellType: cell.type,
        symbol:
          resolveSymbolFor(
            symbolCtx,
            styleKeyOfCell(cell.name),
            cell.type,
            cell.ports.map((p) => p.name),
          ) ?? undefined,
        label: symbol.label,
      };
    }
    const modPort = portByBoundaryId.get(n.id)!;
    return {
      ...base,
      id: n.id,
      key: styleKeyOfModulePort(modPort.name),
      kind: modPort.direction === 'output' ? ('modulePortOut' as const) : ('modulePortIn' as const),
      name: modPort.name,
      label: modPort.name,
      ports: [],
    };
  });

  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const epToNodeRef = (ep: Endpoint): EdgeNodeRef =>
    ep.cell !== undefined
      ? { nodeKey: styleKeyOfCell(ep.cell), port: ep.port }
      : { nodeKey: styleKeyOfModulePort(ep.port), port: null };

  const laidOutEdges: LaidOutEdge[] = (result.edges ?? []).map((e) => {
    const src = edgeById.get(e.id)!;
    return {
      id: e.id,
      sections: (e.sections ?? []).map((s) => [
        s.startPoint,
        ...(s.bendPoints ?? []),
        s.endPoint,
      ]),
      bitWidth: src.bits.length,
      netName: src.netName,
      from: epToNodeRef(src.from),
      to: epToNodeRef(src.to),
    };
  });

  return {
    width: result.width ?? 0,
    height: result.height ?? 0,
    nodes,
    edges: laidOutEdges,
  };
};
