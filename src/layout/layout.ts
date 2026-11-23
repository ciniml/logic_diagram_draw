/**
 * elkjs による自動レイアウト。
 * 中立ネットリストモデルのモジュール 1 つを、描画用のジオメトリへ変換する。
 *
 * 展開表示(expandedKeys)は、子モジュールを本関数の再帰呼び出しで独立に
 * レイアウトし(interactive 戦略もトップレベルと同様に効く)、その結果を
 * 固定サイズのコンテナとして親レイアウトへ埋め込む方式で実現する。
 * コンテナの境界ポートは子図の境界矢羽ノードの位置から決め、
 * ポート ↔ 矢羽はスタブ配線で接続する。
 */

// メインエントリ('elkjs')は Node 用 web-worker を require するため、ブラウザ同梱版を使う
import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs';
import type { BitId, Cell, Module } from '../netlist/model';
import { extractEdges, type Endpoint } from '../netlist/connectivity';
import { OrthoRouter, type Rect, type RouteEnd, type RouteRequest } from './router';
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
  side: 'west' | 'east' | 'north' | 'south';
}

export interface LaidOutNode {
  id: string;
  /**
   * スタイル文書のキー。セル: インスタンス名、境界ポート: "port:<名前>"、
   * 展開表示の内部ノード: "<インスタンス名>/<内部キー>"
   */
  key: string;
  kind: 'cell' | 'modulePortIn' | 'modulePortOut';
  /** インスタンス名 or ポート名 */
  name: string;
  /** セル種別(kind === 'cell' のみ) */
  cellType?: string;
  /** 割り付けられたシンボル(なければ箱で描画) */
  symbol?: SymbolDef;
  /** ノードの向き(シンボル形状の描画変換に使う) */
  orient?: Orient;
  /** 展開表示のコンテナ(内部を図中に展開している) */
  expanded?: boolean;
  /** 展開されたコンテナの内部ノード */
  inner?: boolean;
  /** 描画しないノード(座標保存のためだけに diagram へ含める) */
  hidden?: boolean;
  /** 境界ポートのビット幅(kind が modulePort* のとき) */
  bitWidth?: number;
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
  /** コンテナ境界の接続スタブ(幅表示などを抑制する) */
  stub?: boolean;
  /** 経路共有(mergeEdges)の分岐点 */
  junctionPoints?: Point[];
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
  /** コンテナ境界ポートの手動位置(セルキー → ポート名 → 辺に沿った座標) */
  portPositions?: Record<string, Record<string, number>>;
}

/** ポートの縦ピッチ(グリッドの倍数) */
const PORT_PITCH = 20;
const CHAR_W = 7.5;
/** ノード名ラベル(fontSize 9)の 1 文字幅の概算と高さ */
const LABEL_CHAR_W = 5.2;
const LABEL_H = 12;
/** グリッド単位(ノード寸法・ポート位置をこの倍数に載せる) */
const GRID = 10;
const ceilGrid = (v: number) => Math.ceil(v / GRID) * GRID;
/** コンテナ上部のタイトル帯の高さ(子図の座標原点はこの帯の直下) */
export const CONTAINER_HEADER = 20;

/** 保存座標を尊重する ELK interactive 戦略一式 */
const INTERACTIVE_OPTS = {
  'elk.layered.cycleBreaking.strategy': 'INTERACTIVE',
  'elk.layered.layering.strategy': 'INTERACTIVE',
  'elk.layered.crossingMinimization.strategy': 'INTERACTIVE',
  'elk.layered.nodePlacement.strategy': 'INTERACTIVE',
  'elk.separateConnectedComponents': 'false',
} as const;

const nodeId = (cell: string) => `c:${cell}`;
const boundaryId = (port: string) => `p:${port}`;
const portId = (cell: string, port: string) => `c:${cell}:${port}`;

const endpointRef = (ep: Endpoint): { node: string; port: string } =>
  ep.cell !== undefined
    ? { node: nodeId(ep.cell), port: portId(ep.cell, ep.port) }
    : { node: boundaryId(ep.port), port: `${boundaryId(ep.port)}:pin` };

export const styleKeyOfCell = (cellName: string) => cellName;
export const styleKeyOfModulePort = (portName: string) => `port:${portName}`;

/** ノードの向き(r: 時計回り回転角、fx: 左右反転。反転を先に適用) */
export interface Orient {
  r?: 0 | 90 | 180 | 270;
  fx?: boolean;
}

/** 元サイズ w×h の枠内の点を向きに従って変換する(枠サイズも 90/270 で入替) */
export const orientPoint = (p: Point, w: number, h: number, o: Orient): Point => {
  let x = o.fx ? w - p.x : p.x;
  const y = p.y;
  switch (o.r ?? 0) {
    case 90:
      return { x: h - y, y: x };
    case 180:
      return { x: w - x, y: h - y };
    case 270:
      return { x: y, y: w - x };
    default:
      return { x, y };
  }
};

/**
 * 境界ポートノード(矢羽)の接続ピンのノード内相対座標。
 * 入力は先端(東)、出力は末尾の平らな辺(西)。向き・点アンカーに対応。
 */
export const boundaryPinOffset = (node: {
  kind: LaidOutNode['kind'];
  width: number;
  height: number;
  hidden?: boolean;
  orient?: Orient;
}): Point => {
  if (node.hidden) return { x: node.width / 2, y: node.height / 2 };
  const o = node.orient ?? {};
  const rotated = (o.r ?? 0) % 180 !== 0;
  const w0 = rotated ? node.height : node.width;
  const h0 = rotated ? node.width : node.height;
  const basePin = node.kind === 'modulePortIn' ? { x: w0, y: h0 / 2 } : { x: 0, y: h0 / 2 };
  return orientPoint(basePin, w0, h0, o);
};

const SIDES = ['WEST', 'NORTH', 'EAST', 'SOUTH'] as const;
/** FIXED_SIDE のポート辺を向きに従って付け替える */
const orientSide = (side: 'WEST' | 'EAST', o: Orient): (typeof SIDES)[number] => {
  let s: (typeof SIDES)[number] = o.fx ? (side === 'WEST' ? 'EAST' : 'WEST') : side;
  const steps = ((o.r ?? 0) / 90) % 4;
  for (let i = 0; i < steps; i++) s = SIDES[(SIDES.indexOf(s) + 1) % 4];
  return s;
};

interface NodeMeta {
  kind: 'cell' | 'boundary' | 'container';
  key: string;
  name: string;
  cellType?: string;
  symbol?: SymbolDef;
  orient?: Orient;
  label: string;
  portDirection?: 'input' | 'output' | 'inout' | 'unknown';
  /** 境界ポートのビット幅 */
  bitWidth?: number;
}

interface EdgeMeta {
  bits: BitId[];
  netName?: string;
  from: EdgeNodeRef;
  to: EdgeNodeRef;
}

/**
 * @param positions スタイル文書に保存されたノード座標(キー: styleKeyOf*)。
 *   指定があると ELK の interactive モードで既存配置を尊重したレイアウトになる。
 *   展開コンテナの内部ノード("親/子" キー)はコンテナ相対座標。
 * @param expand 階層展開の指定(省略時は展開なし)
 */
export const layoutModule = async (
  module: Module,
  positions?: Record<string, { x: number; y: number }>,
  symbolCtx: SymbolContext = createSymbolContext(),
  expand?: ExpandOptions,
  /** 展開コンテナへの埋め込み用レイアウト(境界ノードを点アンカーにする) */
  forEmbed = false,
  /** ノードキー → 向き */
  orientations?: Record<string, Orient>,
  /** 自動配置の結果をこのグリッドへ寄せる(2 パス目を interactive で実行) */
  gridSnap?: number,
): Promise<LaidOutDiagram> => {
  const elk = new ELK();
  // セル名に ':' 等が含まれても安全に引けるよう、ID → メタ情報の対応を持つ
  const portNameById = new Map<string, string>();
  const nodeMetaById = new Map<string, NodeMeta>();
  const edgeMetaById = new Map<string, EdgeMeta>();

  // 展開セルの子図を再帰レイアウトで先に計算する
  const childDiagrams = new Map<string, LaidOutDiagram>();
  if (expand) {
    for (const cell of module.cells) {
      const key = styleKeyOfCell(cell.name);
      if (!expand.expandedKeys.has(key)) continue;
      const childModule = expand.modules[cell.type];
      if (!childModule) continue;
      const prefix = `${key}/`;
      const childPositions: Record<string, { x: number; y: number }> = {};
      for (const [k, v] of Object.entries(positions ?? {})) {
        if (k.startsWith(prefix) && v.x !== undefined) childPositions[k.slice(prefix.length)] = v;
      }
      const childOverrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(symbolCtx.overrides ?? {})) {
        if (k.startsWith(prefix)) childOverrides[k.slice(prefix.length)] = v;
      }
      const childOrientations: Record<string, Orient> = {};
      for (const [k, v] of Object.entries(orientations ?? {})) {
        if (k.startsWith(prefix)) childOrientations[k.slice(prefix.length)] = v;
      }
      childDiagrams.set(
        cell.name,
        await layoutModule(
          childModule,
          childPositions,
          { ...symbolCtx, overrides: childOverrides },
          undefined,
          true,
          childOrientations,
          gridSnap,
        ),
      );
    }
  }

  /** シンボル or 箱の ElkNode を作る */
  const buildPlainCell = (cell: Cell): ElkNode => {
    const styleKey = styleKeyOfCell(cell.name);
    const orient = orientations?.[styleKey];
    const symbolDef = resolveSymbolFor(
      symbolCtx,
      styleKey,
      cell.type,
      cell.ports.map((p) => p.name),
    );
    nodeMetaById.set(nodeId(cell.name), {
      kind: 'cell',
      key: styleKey,
      name: cell.name,
      cellType: cell.type,
      symbol: symbolDef ?? undefined,
      orient,
      label: resolveSymbol(cell.type).label,
    });

    if (symbolDef) {
      // シンボルあり: サイズ・ピン座標をシンボル定義に固定し、向きを適用する
      const rotated = (orient?.r ?? 0) % 180 !== 0;
      const nodeW = rotated ? symbolDef.height : symbolDef.width;
      const nodeH = rotated ? symbolDef.width : symbolDef.height;
      const ports: ElkPort[] = symbolDef.pins.map((pin) => {
        const id = portId(cell.name, pin.name);
        portNameById.set(id, pin.name);
        const p = orient
          ? orientPoint({ x: pin.x, y: pin.y }, symbolDef.width, symbolDef.height, orient)
          : { x: pin.x, y: pin.y };
        return { id, x: p.x - 1, y: p.y - 1, width: 2, height: 2 };
      });
      return {
        id: nodeId(cell.name),
        width: nodeW,
        height: nodeH,
        ports,
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      };
    }

    // 箱: 寸法・ポート位置ともグリッドに載せる(ポートは 20px ピッチで自前配置)
    const inputs = cell.ports.filter((p) => p.direction !== 'output');
    const outputs = cell.ports.filter((p) => p.direction === 'output');
    const maxPortNameLen = Math.max(0, ...cell.ports.map((p) => p.name.length));
    const width = ceilGrid(
      Math.max(
        70,
        resolveSymbol(cell.type).label.length * CHAR_W + 24,
        maxPortNameLen * 2 * CHAR_W * 0.75 + 30,
      ),
    );
    const height = Math.max(40, Math.max(inputs.length, outputs.length) * PORT_PITCH + PORT_PITCH);
    const rotated = (orient?.r ?? 0) % 180 !== 0;
    const pinOf = (p: (typeof cell.ports)[number]): Point => {
      const isOut = p.direction === 'output';
      const idx = (isOut ? outputs : inputs).indexOf(p);
      return { x: isOut ? width : 0, y: PORT_PITCH * (idx + 1) };
    };
    const ports: ElkPort[] = cell.ports.map((p) => {
      const id = portId(cell.name, p.name);
      portNameById.set(id, p.name);
      const pin = orient ? orientPoint(pinOf(p), width, height, orient) : pinOf(p);
      return { id, x: pin.x - 1, y: pin.y - 1, width: 2, height: 2 };
    });
    return {
      id: nodeId(cell.name),
      width: rotated ? height : width,
      height: rotated ? width : height,
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    };
  };

  /** 展開コンテナの ElkNode(固定サイズ + FIXED_POS ポート)を作る */
  const buildContainerCell = (cell: Cell, cd: LaidOutDiagram): ElkNode => {
    const width = cd.width;
    const height = cd.height + CONTAINER_HEADER;
    nodeMetaById.set(nodeId(cell.name), {
      kind: 'container',
      key: styleKeyOfCell(cell.name),
      name: cell.name,
      cellType: cell.type,
      label: cell.type,
    });
    const manual = expand?.portPositions?.[styleKeyOfCell(cell.name)];
    const ports: ElkPort[] = cell.ports.map((p) => {
      const id = portId(cell.name, p.name);
      portNameById.set(id, p.name);
      // 手動位置があればそれを、なければ子図の境界矢羽ノードの高さに合わせる
      const bnode = cd.nodes.find((n) => n.key === styleKeyOfModulePort(p.name));
      const auto = bnode ? bnode.y + bnode.height / 2 + CONTAINER_HEADER : height / 2;
      const py = Math.max(4, Math.min(height - 4, manual?.[p.name] ?? auto));
      const px = p.direction === 'output' ? width : 0;
      return { id, x: px - 1, y: py - 1, width: 2, height: 2 };
    });
    return {
      id: nodeId(cell.name),
      width,
      height,
      ports,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    };
  };

  const children: ElkNode[] = [];
  for (const cell of module.cells) {
    const key = styleKeyOfCell(cell.name);
    const cd = childDiagrams.get(cell.name);
    const node = cd ? buildContainerCell(cell, cd) : buildPlainCell(cell);
    // ノード名ラベル(箱の左上の外側に描く)の領域を ELK に知らせ、配線や
    // 他ノードがラベルへ重ならないよう間隔を確保させる(描画には使わない)
    const nameLabel: ElkNode['labels'] = cd
      ? undefined
      : [{ text: cell.name, width: cell.name.length * LABEL_CHAR_W, height: LABEL_H }];
    children.push({
      ...node,
      labels: nameLabel,
      layoutOptions: {
        ...node.layoutOptions,
        'elk.nodeLabels.placement': '[OUTSIDE, V_TOP, H_LEFT]',
      },
      ...(positions?.[key] ?? {}),
    });
  }

  for (const port of module.ports) {
    const key = styleKeyOfModulePort(port.name);
    const orient = orientations?.[key];
    // 埋め込み用レイアウトでは矢羽を描かないため、場所を取らない点アンカーにする
    const baseW = forEmbed ? 1 : ceilGrid(Math.max(30, port.name.length * CHAR_W + 16));
    const baseH = forEmbed ? 1 : 20;
    const rotated = (orient?.r ?? 0) % 180 !== 0;
    nodeMetaById.set(boundaryId(port.name), {
      kind: 'boundary',
      key,
      name: port.name,
      label: port.name,
      orient,
      portDirection: port.direction,
      bitWidth: port.bits.length,
    });
    // 接続点: 入力は矢羽の先端(東)、出力は末尾の平らな辺(西)
    const baseSide = port.direction === 'output' ? 'WEST' : 'EAST';
    children.push({
      id: boundaryId(port.name),
      width: rotated ? baseH : baseW,
      height: rotated ? baseW : baseH,
      ports: [
        {
          id: `${boundaryId(port.name)}:pin`,
          width: 2,
          height: 2,
          layoutOptions: {
            'elk.port.side': orient && !forEmbed ? orientSide(baseSide, orient) : baseSide,
          },
        },
      ],
      ...(positions?.[key] ?? {}),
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
      // 同一ポートから出るエッジの経路を共有し、分岐点(junction)を得る
      'elk.layered.mergeEdges': 'true',
      'elk.spacing.nodeNode': '30',
      'elk.layered.spacing.nodeNodeBetweenLayers': '50',
      'elk.spacing.edgeNode': '10',
      'elk.spacing.edgeEdge': '10',
      'elk.padding': '[top=20,left=20,bottom=20,right=20]',
      ...(hasPositions ? INTERACTIVE_OPTS : {}),
    },
    children,
    edges: elkEdges,
  };

  const result = await elk.layout(graph);

  const nodes: LaidOutNode[] = [];
  const laidOutEdges: LaidOutEdge[] = [];
  const cellByName = new Map(module.cells.map((c) => [c.name, c]));

  /** 子図をコンテナ位置へ埋め込む(キーへ "親/" を前置し、座標を絶対化) */
  const embedChildDiagram = (container: LaidOutNode) => {
    const cd = childDiagrams.get(container.name)!;
    const prefix = `${container.key}/`;
    const ox = container.x;
    const oy = container.y + CONTAINER_HEADER;
    for (const n of cd.nodes) {
      // 子図の境界矢羽ノードは描画しない(経路のアンカーとしてのみ使う。
      // コンテナ境界ポートがその役割を担う)が、座標は保存対象として残す。
      // これが無いと interactive 再レイアウトのたびに矢羽が自動配置され、
      // 内部配置全体が揺らいでしまう
      nodes.push({
        ...n,
        id: `${container.id}/${n.id}`,
        key: `${prefix}${n.key}`,
        inner: true,
        hidden: n.kind !== 'cell' || undefined,
        x: n.x + ox,
        y: n.y + oy,
      });
    }
    // ELK は端点をアンカーノードのポート矩形外縁(中心から数 px ずれた位置)に
    // 付けるため、アンカー近傍のエッジ端点を中心へスナップして隙間を閉じる
    const anchorCenter = new Map<string, Point>();
    for (const n of cd.nodes) {
      if (n.kind !== 'cell') {
        anchorCenter.set(n.key, { x: n.x + n.width / 2, y: n.y + n.height / 2 });
      }
    }
    const snapEnd = (pts: Point[], atStart: boolean, center: Point) => {
      if (pts.length < 2) return;
      const idx = atStart ? 0 : pts.length - 1;
      const nb = atStart ? 1 : pts.length - 2;
      const p = pts[idx];
      if (Math.hypot(p.x - center.x, p.y - center.y) > 6) return;
      // 隣接セグメントの直交性を保ったまま端点を中心へ寄せる
      if (Math.abs(pts[nb].y - p.y) < 0.5) pts[nb] = { x: pts[nb].x, y: center.y };
      else if (Math.abs(pts[nb].x - p.x) < 0.5) pts[nb] = { x: center.x, y: pts[nb].y };
      pts[idx] = { x: center.x, y: center.y };
    };

    // 端点参照は hidden の矢羽ノード(inst/port:x)を含めてそのまま前置する。
    // ウェイポイント編集や追従計算のアンカーが実際の配線始点と一致する
    for (const e of cd.edges) {
      const sections = e.sections.map((pts) => pts.map((pt) => ({ ...pt })));
      const fromCenter = anchorCenter.get(e.from.nodeKey);
      const toCenter = anchorCenter.get(e.to.nodeKey);
      if (fromCenter && sections[0]) snapEnd(sections[0], true, fromCenter);
      if (toCenter && sections[sections.length - 1]) {
        snapEnd(sections[sections.length - 1], false, toCenter);
      }
      laidOutEdges.push({
        ...e,
        id: `${container.name}/${e.id}`,
        sections: sections.map((pts) => pts.map((p) => ({ x: p.x + ox, y: p.y + oy }))),
        junctionPoints: e.junctionPoints?.map((p) => ({ x: p.x + ox, y: p.y + oy })),
        netName: e.netName !== undefined ? `${container.name}/${e.netName}` : undefined,
        from: { ...e.from, nodeKey: `${prefix}${e.from.nodeKey}` },
        to: { ...e.to, nodeKey: `${prefix}${e.to.nodeKey}` },
      });
    }
    // コンテナ境界ポート ↔ 子図の境界矢羽ノードをつなぐスタブ
    const cell = cellByName.get(container.name);
    for (const p of container.ports) {
      const bnode = cd.nodes.find((n) => n.key === styleKeyOfModulePort(p.name));
      if (!bnode) continue;
      // アンカーは 1x1 の点なので中心へつなぐ
      const pin = {
        x: bnode.x + bnode.width / 2 + ox,
        y: bnode.y + bnode.height / 2 + oy,
      };
      const portAbs = { x: container.x + p.x, y: container.y + p.y };
      laidOutEdges.push({
        id: `${container.name}/stub:${p.name}`,
        sections: [[portAbs, pin]],
        bitWidth: cell?.ports.find((cp) => cp.name === p.name)?.bits.length ?? 1,
        netName: undefined,
        from: { nodeKey: container.key, port: p.name },
        to: { nodeKey: container.key, port: p.name },
        stub: true,
      });
    }
  };

  for (const n of result.children ?? []) {
    const meta = nodeMetaById.get(n.id);
    if (!meta) continue;
    // ELK のポート座標は矩形の左上なので、中心へ補正して返す
    const ports: LaidOutPort[] = (n.ports ?? []).map((p) => {
      const cx = (p.x ?? 0) + (p.width ?? 0) / 2;
      const cy = (p.y ?? 0) + (p.height ?? 0) / 2;
      const w = n.width ?? 0;
      const h = n.height ?? 0;
      // 最も近い辺をポートの向きとする
      const dists: [number, LaidOutPort['side']][] = [
        [cx, 'west'],
        [w - cx, 'east'],
        [cy, 'north'],
        [h - cy, 'south'],
      ];
      dists.sort((a, b) => a[0] - b[0]);
      return { name: portNameById.get(p.id!) ?? '', x: cx, y: cy, side: dists[0][1] };
    });
    const base = { x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0, ports };

    if (meta.kind === 'boundary') {
      nodes.push({
        ...base,
        id: n.id,
        key: meta.key,
        kind: meta.portDirection === 'output' ? 'modulePortOut' : 'modulePortIn',
        name: meta.name,
        orient: meta.orient,
        label: meta.label,
        bitWidth: meta.bitWidth,
        ports: [],
      });
      continue;
    }
    const laidOut: LaidOutNode = {
      ...base,
      id: n.id,
      key: meta.key,
      kind: 'cell',
      name: meta.name,
      cellType: meta.cellType,
      symbol: meta.symbol,
      orient: meta.orient,
      expanded: meta.kind === 'container' || undefined,
      label: meta.label,
    };
    nodes.push(laidOut);
    if (meta.kind === 'container') embedChildDiagram(laidOut);
  }

  for (const e of result.edges ?? []) {
    const meta = edgeMetaById.get(e.id);
    if (!meta) continue;
    laidOutEdges.push({
      id: e.id,
      sections: (e.sections ?? []).map((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]),
      bitWidth: meta.bits.length,
      netName: meta.netName,
      from: meta.from,
      to: meta.to,
      junctionPoints: e.junctionPoints?.map((p) => ({ x: p.x, y: p.y })),
    });
  }

  const diagramOut: LaidOutDiagram = {
    width: result.width ?? 0,
    height: result.height ?? 0,
    nodes,
    edges: laidOutEdges,
  };

  /**
   * ノード移動量をダイアグラムへ適用する。ノードを移動し、エッジは両端の
   * ズレ量が同じなら経路ごと平行移動、異なる場合は端点のみ直交性を保って追従。
   * 内部ノード("親/子" キー)は親コンテナの移動量に従う。
   */
  const applyDeltas = (delta: Map<string, Point>, smallOnly = false): Set<LaidOutEdge> => {
    /** Z 字で仮に引き直したエッジ(後で障害物回避ルータに掛ける) */
    const largeGap = new Set<LaidOutEdge>();
    const deltaOf = (key: string): Point => {
      const slash = key.indexOf('/');
      return delta.get(slash < 0 ? key : key.slice(0, slash)) ?? { x: 0, y: 0 };
    };
    const moveEnd = (pts: Point[], atStart: boolean, d: Point) => {
      if (pts.length < 2 || (d.x === 0 && d.y === 0)) return;
      const idx = atStart ? 0 : pts.length - 1;
      const nb = atStart ? 1 : pts.length - 2;
      const p = pts[idx];
      const np = { x: p.x + d.x, y: p.y + d.y };
      if (Math.abs(pts[nb].y - p.y) < 0.5) pts[nb] = { x: pts[nb].x, y: np.y };
      else if (Math.abs(pts[nb].x - p.x) < 0.5) pts[nb] = { x: np.x, y: pts[nb].y };
      pts[idx] = np;
    };
    for (const n of diagramOut.nodes) {
      const d = deltaOf(n.key);
      n.x += d.x;
      n.y += d.y;
    }
    for (const e of diagramOut.edges) {
      const df = deltaOf(e.from.nodeKey);
      const dt = deltaOf(e.to.nodeKey);
      if (df.x === dt.x && df.y === dt.y) {
        e.sections = e.sections.map((pts) => pts.map((p) => ({ x: p.x + df.x, y: p.y + df.y })));
        e.junctionPoints = e.junctionPoints?.map((p) => ({ x: p.x + df.x, y: p.y + df.y }));
        continue;
      }
      if (e.sections.length === 0) continue;
      const gap = Math.max(Math.abs(df.x - dt.x), Math.abs(df.y - dt.y));
      if (smallOnly || gap <= 5) {
        // 小さなズレ: 端点のみ追従(ELK の経路形状を保持)。
        // 1 本の直線(2 点)で両端のズレが直交方向に異なる場合は、
        // 中点に小さな段差を入れて直交性を保つ
        const only = e.sections.length === 1 && e.sections[0].length === 2;
        if (only) {
          const [a0, b0] = e.sections[0];
          const a = { x: a0.x + df.x, y: a0.y + df.y };
          const b = { x: b0.x + dt.x, y: b0.y + dt.y };
          const horiz = Math.abs(a0.y - b0.y) < 0.5;
          if (horiz && Math.abs(a.y - b.y) >= 0.5) {
            const mx = (a.x + b.x) / 2;
            e.sections = [[a, { x: mx, y: a.y }, { x: mx, y: b.y }, b]];
            continue;
          }
          if (!horiz && Math.abs(a.x - b.x) >= 0.5) {
            const my = (a.y + b.y) / 2;
            e.sections = [[a, { x: a.x, y: my }, { x: b.x, y: my }, b]];
            continue;
          }
          // 2 点の線に moveEnd を両端から掛けると同じズレが二重に効くため直接置く
          e.sections = [[a, b]];
          continue;
        }
        moveEnd(e.sections[0], true, df);
        moveEnd(e.sections[e.sections.length - 1], false, dt);
        continue;
      }
      // 大きなズレ: 中間セグメントが取り残されて宙に浮くため、
      // 新しい端点間のシンプルな直交 Z 字経路へ引き直す
      const first = e.sections[0];
      const last = e.sections[e.sections.length - 1];
      const a = { x: first[0].x + df.x, y: first[0].y + df.y };
      const b = { x: last[last.length - 1].x + dt.x, y: last[last.length - 1].y + dt.y };
      if (Math.abs(a.y - b.y) < 0.5 || Math.abs(a.x - b.x) < 0.5) {
        e.sections = [[a, b]];
      } else {
        const midX = (a.x + b.x) / 2;
        e.sections = [[a, { x: midX, y: a.y }, { x: midX, y: b.y }, b]];
      }
      e.junctionPoints = undefined;
      largeGap.add(e);
    }
    return largeGap;
  };

  if (hasPositions) {
    // ユーザー指定座標を正とする: interactive は間隔制約などで座標を動かすため、
    // 保存座標を持つノードはレイアウト後に必ずその座標へ戻す
    const delta = new Map<string, Point>();
    for (const n of diagramOut.nodes) {
      if (n.key.includes('/')) continue;
      const stored = positions?.[n.key];
      if (stored?.x === undefined || stored?.y === undefined) continue;
      delta.set(n.key, { x: stored.x - n.x, y: stored.y - n.y });
    }
    rerouteEdges(diagramOut, applyDeltas(delta));
  } else if (gridSnap && gridSnap > 0) {
    // 自動配置(保存座標なし)のときは、後処理でノード座標をグリッドへ丸める
    const g = gridSnap;
    const delta = new Map<string, Point>();
    for (const n of diagramOut.nodes) {
      if (n.key.includes('/')) continue;
      delta.set(n.key, {
        x: Math.round(n.x / g) * g - n.x,
        y: Math.round(n.y / g) * g - n.y,
      });
    }
    // 丸めのズレは最大 g/2 だが、両端が逆向きに丸められると差は g 近くになる。
    // Z 字の引き直しは障害物を考慮しないため、ここでは常に端点追従で済ませる
    applyDeltas(delta, true);
  }
  // 矢羽ノードの実ピンへエッジ端点を吸着する(ELK はポート矩形外縁へ端点を
  // 付けるため、そのままだと数 px の隙間が見える)
  {
    const nodeByKey2 = new Map(diagramOut.nodes.map((n) => [n.key, n]));
    const snapAbs = (pts: Point[], atStart: boolean, target: Point) => {
      if (pts.length < 2) return;
      const idx = atStart ? 0 : pts.length - 1;
      const nb = atStart ? 1 : pts.length - 2;
      const p = pts[idx];
      if (Math.hypot(p.x - target.x, p.y - target.y) > 8) return;
      if (Math.abs(pts[nb].y - p.y) < 0.5) pts[nb] = { x: pts[nb].x, y: target.y };
      else if (Math.abs(pts[nb].x - p.x) < 0.5) pts[nb] = { x: target.x, y: pts[nb].y };
      pts[idx] = { x: target.x, y: target.y };
    };
    for (const e of diagramOut.edges) {
      for (const [ref, atStart] of [
        [e.from, true],
        [e.to, false],
      ] as const) {
        const node = nodeByKey2.get(ref.nodeKey);
        if (!node || node.kind === 'cell' || node.hidden) continue;
        const pin = boundaryPinOffset(node);
        const target = { x: node.x + pin.x, y: node.y + pin.y };
        const sec = atStart ? e.sections[0] : e.sections[e.sections.length - 1];
        if (sec) snapAbs(sec, atStart, target);
      }
    }
  }
  if (hasPositions) {
    // 保存座標へ戻したノードや引き直した配線は ELK の算出した図の範囲を
    // はみ出すことがあるため、実際の範囲(+ 余白)で図のサイズを取り直す
    let maxX = 0;
    let maxY = 0;
    for (const n of diagramOut.nodes) {
      if (n.hidden) continue;
      const right = n.kind === 'cell' ? Math.max(n.x + n.width, n.x + n.name.length * LABEL_CHAR_W) : n.x + n.width;
      maxX = Math.max(maxX, right);
      maxY = Math.max(maxY, n.y + n.height);
    }
    for (const e of diagramOut.edges) {
      for (const sec of e.sections) {
        for (const p of sec) {
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
      }
    }
    diagramOut.width = Math.max(diagramOut.width, maxX + 20);
    diagramOut.height = Math.max(diagramOut.height, maxY + 20);
  }
  return diagramOut;
};

/** ノード名ラベル(箱の左上外側、fontSize 9)の概算矩形 */
const nameLabelRect = (n: LaidOutNode): Rect => ({
  x: n.x,
  y: n.y - LABEL_H - 2,
  width: n.name.length * LABEL_CHAR_W,
  height: LABEL_H,
});

/** 軸平行な線分が矩形の内部(1px 内側)を通るか。斜め線分は常に true */
const segmentHitsRect = (a: Point, b: Point, r: Rect): boolean => {
  const x0 = r.x + 1;
  const x1 = r.x + r.width - 1;
  const y0 = r.y + 1;
  const y1 = r.y + r.height - 1;
  if (Math.abs(a.y - b.y) < 0.5) {
    return a.y > y0 && a.y < y1 && Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1;
  }
  if (Math.abs(a.x - b.x) < 0.5) {
    return a.x > x0 && a.x < x1 && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
  }
  return true;
};

/**
 * ノード移動後に使えなくなった経路を障害物回避ルータで引き直す。
 * 対象: Z 字で仮置きしたエッジ(forced)と、ノード・ノード名ラベルを
 * 貫通している・斜め線分を含むエッジ。それ以外の経路は ELK の結果を保ち、
 * 占有として登録して新しい経路が重ならないようにする。
 * 展開コンテナの内部エッジは子図側で処理済みのため対象外。
 */
const rerouteEdges = (diagram: LaidOutDiagram, forced: Set<LaidOutEdge>) => {
  const top = diagram.nodes.filter((n) => !n.hidden && !n.inner);
  const nodeByKey = new Map(diagram.nodes.map((n) => [n.key, n]));
  const obstacles: { key: string; rect: Rect }[] = [];
  for (const n of top) {
    obstacles.push({ key: n.key, rect: n });
    if (n.kind === 'cell' && !n.expanded) obstacles.push({ key: n.key, rect: nameLabelRect(n) });
  }
  const netOf = (e: LaidOutEdge) => `${e.from.nodeKey}\u0000${e.from.port ?? ''}`;
  const isInner = (e: LaidOutEdge) => e.stub || e.from.nodeKey.includes('/') || e.to.nodeKey.includes('/');

  const needsReroute = (e: LaidOutEdge): boolean => {
    if (forced.has(e)) return true;
    const pts = e.sections.flat();
    for (let i = 0; i + 1 < pts.length; i++) {
      for (const o of obstacles) {
        // シンボル内部のピン(MUX の S など)へ入る端の線分は自ノードを通ってよい
        const own =
          (i === 0 && o.key === e.from.nodeKey) ||
          (i === pts.length - 2 && o.key === e.to.nodeKey);
        if (!own && segmentHitsRect(pts[i], pts[i + 1], o.rect)) return true;
      }
    }
    return false;
  };

  const endOf = (ref: EdgeNodeRef): RouteEnd | null => {
    const n = nodeByKey.get(ref.nodeKey);
    if (!n) return null;
    if (n.kind === 'cell') {
      const port = n.ports.find((p) => p.name === ref.port);
      if (!port) return null;
      return { p: { x: n.x + port.x, y: n.y + port.y }, side: port.side, node: n };
    }
    const pin = boundaryPinOffset(n);
    if (n.hidden) {
      return { p: { x: n.x + pin.x, y: n.y + pin.y }, side: n.kind === 'modulePortIn' ? 'east' : 'west' };
    }
    // 矢羽のピンは外縁上にあるので、最も近い辺をピンの向きとする
    const dists: [number, RouteEnd['side']][] = [
      [pin.x, 'west'],
      [n.width - pin.x, 'east'],
      [pin.y, 'north'],
      [n.height - pin.y, 'south'],
    ];
    dists.sort((a, b) => a[0] - b[0]);
    return { p: { x: n.x + pin.x, y: n.y + pin.y }, side: dists[0][1], node: n };
  };

  const targets: { e: LaidOutEdge; req: RouteRequest }[] = [];
  const kept: LaidOutEdge[] = [];
  for (const e of diagram.edges) {
    if (isInner(e) || !needsReroute(e)) {
      kept.push(e);
      continue;
    }
    const from = endOf(e.from);
    const to = endOf(e.to);
    if (!from || !to) {
      kept.push(e);
      continue;
    }
    targets.push({ e, req: { from, to, net: netOf(e) } });
  }
  if (targets.length === 0) return;

  const router = new OrthoRouter(
    obstacles.map((o) => o.rect),
    targets.map((t) => t.req),
  );
  for (const e of kept) for (const sec of e.sections) router.addOccupied(sec, netOf(e));
  const paths = router.routeAll(targets.map((t) => t.req));
  targets.forEach(({ e }, k) => {
    const path = paths[k];
    if (!path) return; // 経路なし: 仮置き(Z 字 or 元の経路)のまま
    e.sections = [path];
    e.junctionPoints = undefined;
  });
};
