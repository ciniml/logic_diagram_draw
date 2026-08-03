/**
 * レイアウト済みダイアグラムの SVG 描画 + パン/ズーム + 編集操作
 * (ノードのドラッグ移動・選択・配線ウェイポイント編集)。
 * DiagramContents は描画のみの純粋コンポーネントで、SVG エクスポートにも使う。
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import { orientPoint, type EdgeNodeRef, type LaidOutDiagram, type LaidOutEdge, type LaidOutNode, type Point } from '../layout/layout';

export type Selection = { kind: 'node'; keys: string[] } | { kind: 'net'; key: string } | null;

/** エッジのスタイルキー(名前付きネットはネット名、無名はエッジ ID) */
export const edgeStyleKey = (edge: LaidOutEdge): string => edge.netName ?? edge.id;

/** ネット内でエッジ 1 本を識別するキー(手動経路の保存に使う) */
export const edgeRouteKey = (edge: LaidOutEdge): string =>
  `${edge.from.nodeKey}.${edge.from.port ?? ''}->${edge.to.nodeKey}.${edge.to.port ?? ''}`;

export interface DiagramStyles {
  /** ノードキー → 塗り色 */
  nodeColors?: Record<string, string>;
  /** ネットキー → 配線色 */
  netColors?: Record<string, string>;
  /** ノードキー → 表示名(インスタンス名の代わり) */
  nodeLabels?: Record<string, string>;
  /** ネットキー → (エッジ経路キー → ウェイポイント列) */
  netRoutes?: Record<string, Record<string, Point[]>>;
  /** ノードキー → ラベル位置オフセット */
  nodeLabelOffsets?: Record<string, Point>;
  /** グループ ID → メンバーノードキー */
  groups?: Record<string, { label?: string; nodes: string[] }>;
  /** ノードキー → (ポート名 → ポート名ラベルのオフセット) */
  portLabelOffsets?: Record<string, Record<string, Point>>;
  /** ノード名ラベルを全体で非表示にする(ビュー設定) */
  hideNodeLabels?: boolean;
  /** ノードキー → ノード名ラベルの個別非表示 */
  nodeLabelHidden?: Record<string, boolean>;
  /** ネットキー → (エッジ経路キー → ビット幅数字のオフセット) */
  netWidthLabelOffsets?: Record<string, Record<string, Point>>;
  /** ネットキー → (エッジ経路キー → バス斜線マークの調整) */
  netBusMarks?: Record<string, Record<string, { d?: number; flip?: boolean }>>;
  /** 図全体の既定スタイル */
  theme?: {
    nodeStrokeColor?: string;
    nodeFillColor?: string;
    nodeStrokeWidth?: number;
    edgeColor?: string;
    edgeWidth?: number;
    portInFillColor?: string;
    portOutFillColor?: string;
  };
}

/** テーマ + 既定値を解決した描画パラメータ */
export interface ResolvedTheme {
  nodeStroke: string;
  nodeFill: string;
  nodeStrokeWidth: number;
  edgeColor: string;
  edgeWidth: number;
  portInFill: string;
  portOutFill: string;
}

export const resolveTheme = (theme?: DiagramStyles['theme']): ResolvedTheme => ({
  nodeStroke: theme?.nodeStrokeColor ?? '#333',
  nodeFill: theme?.nodeFillColor ?? '#ffffff',
  nodeStrokeWidth: theme?.nodeStrokeWidth ?? 1.5,
  edgeColor: theme?.edgeColor ?? '#2266aa',
  edgeWidth: theme?.edgeWidth ?? 1.2,
  portInFill: theme?.portInFillColor ?? '#e8f1fb',
  portOutFill: theme?.portOutFillColor ?? '#fbeee8',
});

/** ウェイポイントドラッグ中の一時状態 */
export interface WaypointDrag {
  netKey: string;
  routeKey: string;
  points: Point[];
  index: number;
  /** エッジ両端(ポート)の絶対座標。直交ガイドスナップの基準 */
  anchorA: Point | null;
  anchorB: Point | null;
  /** スナップ中のガイド線(基準点 → ウェイポイント) */
  guides?: { a: Point; b: Point }[];
  /** ドラッグ開始位置(クリック判定用、クライアント座標) */
  startX: number;
  startY: number;
}

/** ラベル text 要素へ展開するイベントハンドラ */
interface LabelHandlers {
  onPointerDown?: (e: React.PointerEvent<SVGTextElement>) => void;
  onDoubleClick?: (e: React.MouseEvent<SVGTextElement>) => void;
  style?: React.CSSProperties;
}

interface Handlers {
  onNodePointerDown?: (node: LaidOutNode, e: React.PointerEvent<SVGGElement>) => void;
  onNodeDoubleClick?: (node: LaidOutNode) => void;
  onEdgeClick?: (edge: LaidOutEdge) => void;
  /** ノードラベルのドラッグ開始 */
  onLabelPointerDown?: (node: LaidOutNode, e: React.PointerEvent<SVGTextElement>) => void;
  /** ノードラベルのダブルクリック(位置リセット) */
  onLabelDoubleClick?: (node: LaidOutNode) => void;
  /** コンテナポート名ラベルのドラッグ開始 */
  onPortLabelPointerDown?: (
    node: LaidOutNode,
    portName: string,
    e: React.PointerEvent<SVGTextElement>,
  ) => void;
  /** コンテナポート名ラベルのダブルクリック(位置リセット) */
  onPortLabelDoubleClick?: (node: LaidOutNode, portName: string) => void;
  /** コンテナ境界ポートのドラッグ開始 */
  onPortPointerDown?: (node: LaidOutNode, portName: string, e: React.PointerEvent<SVGElement>) => void;
  /** コンテナ境界ポートのダブルクリック(自動位置へ) */
  onPortDoubleClick?: (node: LaidOutNode, portName: string) => void;
  /** 選択中エッジ上での押下(ウェイポイント新規作成) */
  onEdgePointerDown?: (
    edge: LaidOutEdge,
    displayedPts: Point[],
    custom: Point[],
    e: React.PointerEvent<SVGElement>,
  ) => void;
  onWaypointPointerDown?: (
    edge: LaidOutEdge,
    index: number,
    custom: Point[],
    e: React.PointerEvent<SVGElement>,
  ) => void;
  onWaypointDoubleClick?: (edge: LaidOutEdge, index: number, custom: Point[]) => void;
  /** ビット幅数字のドラッグ開始 */
  onWidthLabelPointerDown?: (edge: LaidOutEdge, e: React.PointerEvent<SVGTextElement>) => void;
  /** ビット幅数字のダブルクリック(位置リセット) */
  onWidthLabelDoubleClick?: (edge: LaidOutEdge) => void;
  /** バス斜線マークのドラッグ開始(displayedPts は現在の経路点列) */
  onBusMarkPointerDown?: (
    edge: LaidOutEdge,
    displayedPts: Point[],
    e: React.PointerEvent<SVGElement>,
  ) => void;
  /** バス斜線マークのダブルクリック(向き反転) */
  onBusMarkDoubleClick?: (edge: LaidOutEdge) => void;
}

const SELECT_COLOR = '#e6631c';

/** ラベルドラッグ中に所属先を示す点線 */
const LeaderLine = ({ from, to }: { from: Point; to: Point }) => (
  <line
    x1={from.x}
    y1={from.y}
    x2={to.x}
    y2={to.y}
    stroke="#999"
    strokeWidth={0.8}
    strokeDasharray="3 2"
    pointerEvents="none"
  />
);

/** 折れ線の全長 */
const pathLength = (pts: Point[]): number => {
  let len = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    len += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
  }
  return len;
};

/** 折れ線に沿って距離 d の点と、その位置の単位方向ベクトル */
const pointAlong = (pts: Point[], d: number): { p: Point; u: Point } => {
  let rest = Math.max(0, d);
  for (let i = 0; i + 1 < pts.length; i++) {
    const dx = pts[i + 1].x - pts[i].x;
    const dy = pts[i + 1].y - pts[i].y;
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    if (rest <= len || i + 2 >= pts.length) {
      const t = Math.min(1, rest / len);
      return { p: { x: pts[i].x + dx * t, y: pts[i].y + dy * t }, u: { x: dx / len, y: dy / len } };
    }
    rest -= len;
  }
  return { p: pts[0], u: { x: 1, y: 0 } };
};

/** 点 q に最も近い折れ線上の位置(経路に沿った距離) */
const closestAlong = (pts: Point[], q: Point): number => {
  let best = 0;
  let bestDist = Infinity;
  let acc = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const dx = pts[i + 1].x - pts[i].x;
    const dy = pts[i + 1].y - pts[i].y;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q.x - pts[i].x) * dx + (q.y - pts[i].y) * dy) / len2));
    const px = pts[i].x + dx * t - q.x;
    const py = pts[i].y + dy * t - q.y;
    const dist = Math.hypot(px, py);
    if (dist < bestDist) {
      bestDist = dist;
      best = acc + len * t;
    }
    acc += len;
  }
  return best;
};

/**
 * 同じ点から始まる 2 本の折れ線が分かれる位置を求める。
 * 完全に重なったまま終わる(分岐しない)場合は null。
 */
const divergencePoint = (A: Point[], B: Point[]): Point | null => {
  const eq = (p: Point, q: Point) => Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5;
  if (A.length < 2 || B.length < 2 || !eq(A[0], B[0])) return null;
  let ia = 0;
  let ib = 0;
  let pa = A[0];
  let pb = B[0];
  for (let guard = 0; guard < 1000; guard++) {
    if (ia >= A.length - 1 || ib >= B.length - 1) return null;
    const da = { x: A[ia + 1].x - pa.x, y: A[ia + 1].y - pa.y };
    const db = { x: B[ib + 1].x - pb.x, y: B[ib + 1].y - pb.y };
    const la = Math.hypot(da.x, da.y);
    const lb = Math.hypot(db.x, db.y);
    if (la < 0.5) {
      ia++;
      pa = A[ia];
      continue;
    }
    if (lb < 0.5) {
      ib++;
      pb = B[ib];
      continue;
    }
    const dot = (da.x * db.x + da.y * db.y) / (la * lb);
    if (dot < 0.999) return pa;
    const step = Math.min(la, lb);
    pa = { x: pa.x + (da.x / la) * step, y: pa.y + (da.y / la) * step };
    pb = { x: pb.x + (db.x / lb) * step, y: pb.y + (db.y / lb) * step };
    if (step >= la - 0.01) {
      ia++;
      pa = A[ia];
    }
    if (step >= lb - 0.01) {
      ib++;
      pb = B[ib];
    }
  }
  return null;
};

/** ジャンプ(飛び越え)の半径 */
const HOP_R = 4;

/**
 * 折れ線をパス文字列にする。hops は「セグメント番号 → そのセグメント上の
 * 交差点 x 座標(水平セグメント)」で、そこに上向き半円のジャンプを入れる。
 */
const pathWithHops = (pts: Point[], hops: Map<number, number[]>): string => {
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const xs = hops.get(i);
    if (!xs || xs.length === 0 || Math.abs(a.y - b.y) > 0.5) {
      d += ` L ${b.x} ${b.y}`;
      continue;
    }
    const dir = Math.sign(b.x - a.x) || 1;
    const sorted = [...xs].sort((p, q) => (p - q) * dir);
    for (const hx of sorted) {
      d += ` L ${hx - HOP_R * dir} ${a.y}`;
      // 進行方向によらず上向き(y-)に膨らむ半円
      d += ` A ${HOP_R} ${HOP_R} 0 0 ${dir > 0 ? 1 : 0} ${hx + HOP_R * dir} ${a.y}`;
    }
    d += ` L ${b.x} ${b.y}`;
  }
  return d;
};

/** バス(多ビット)エッジの斜線マーク。d で経路上の位置、flip で向きを反転 */
const BusMark = ({
  pts,
  color,
  d,
  flip,
  onPointerDown,
  onDoubleClick,
}: {
  pts: Point[];
  color: string;
  d?: number;
  flip?: boolean;
  onPointerDown?: (e: React.PointerEvent<SVGElement>) => void;
  onDoubleClick?: () => void;
}) => {
  if (pts.length < 2) return null;
  const total = pathLength(pts);
  if (total < 6) return null;
  const dist = Math.max(3, Math.min(total - 3, d ?? Math.min(10, total / 2)));
  const { p, u } = pointAlong(pts, dist);
  const sx = flip ? (u.x + u.y) / Math.SQRT2 : (u.x - u.y) / Math.SQRT2;
  const sy = flip ? (u.y - u.x) / Math.SQRT2 : (u.x + u.y) / Math.SQRT2;
  const L = 4.5;
  return (
    <g>
      <line
        x1={p.x - sx * L}
        y1={p.y - sy * L}
        x2={p.x + sx * L}
        y2={p.y + sy * L}
        stroke={color}
        strokeWidth={1.3}
        pointerEvents="none"
      />
      {onPointerDown && (
        <circle
          cx={p.x}
          cy={p.y}
          r={6}
          fill="transparent"
          style={{ cursor: 'move' }}
          onPointerDown={onPointerDown}
          onDoubleClick={onDoubleClick}
        />
      )}
    </g>
  );
};

const CellBody = ({
  node,
  fill,
  label,
  labelOffset,
  showLabel,
  labelDragging,
  selected,
  labelHandlers,
  theme,
}: {
  node: LaidOutNode;
  fill?: string;
  label?: string;
  labelOffset: Point;
  showLabel: boolean;
  labelDragging?: boolean;
  selected: boolean;
  labelHandlers?: LabelHandlers;
  theme: ResolvedTheme;
}) => (
  <>
    <rect
      width={node.width}
      height={node.height}
      fill={fill ?? theme.nodeFill}
      stroke={selected ? SELECT_COLOR : theme.nodeStroke}
      strokeWidth={selected ? theme.nodeStrokeWidth + 1 : theme.nodeStrokeWidth}
      rx={2}
    />
    <text
      x={node.width / 2}
      y={node.height / 2}
      textAnchor="middle"
      dominantBaseline="central"
      fontSize={13}
      fontWeight={600}
      fill="#222"
    >
      {node.label}
    </text>
    {showLabel && labelDragging && (
      <LeaderLine from={{ x: labelOffset.x, y: -5 + labelOffset.y }} to={{ x: 0, y: 0 }} />
    )}
    {showLabel && (
      <text x={labelOffset.x} y={-5 + labelOffset.y} fontSize={9} fill="#888" {...labelHandlers}>
        {label ?? node.name}
      </text>
    )}
    {node.ports.map((p) => {
      const horiz = p.side === 'west' || p.side === 'east';
      return (
        <g key={p.name} transform={`translate(${p.x}, ${p.y})`}>
          <circle r={2} fill="#333" />
          <text
            x={horiz ? (p.side === 'west' ? 4 : -4) : 0}
            y={horiz ? 0 : p.side === 'north' ? 8 : -7}
            textAnchor={horiz ? (p.side === 'west' ? 'start' : 'end') : 'middle'}
            dominantBaseline="central"
            fontSize={8}
            fill="#555"
          >
            {p.name}
          </text>
        </g>
      );
    })}
  </>
);

/** シンボル形状のみの描画(セル本体とシンボルエディタのプレビューで共用) */
export const SymbolShapes = ({
  symbol,
  fill,
  stroke,
  strokeWidth,
}: {
  symbol: NonNullable<LaidOutNode['symbol']>;
  fill?: string;
  stroke: string;
  strokeWidth: number;
}) => (
  <>
    {symbol.shapes.map((s, i) => {
      if (s.kind === 'path') {
        return (
          <path
            key={i}
            d={s.d}
            fill={s.fill ?? fill ?? '#fff'}
            stroke={s.stroke ?? stroke}
            strokeWidth={strokeWidth}
          />
        );
      }
      if (s.kind === 'circle') {
        return (
          <circle
            key={i}
            cx={s.cx}
            cy={s.cy}
            r={s.r}
            fill={s.fill ?? fill ?? '#fff'}
            stroke={stroke}
            strokeWidth={strokeWidth}
          />
        );
      }
      return (
        <text
          key={i}
          x={s.x}
          y={s.y}
          fontSize={s.fontSize ?? 9}
          textAnchor={s.anchor ?? 'start'}
          fill="#222"
        >
          {s.text}
        </text>
      );
    })}
  </>
);

/** シンボル定義に基づく描画(ゲート形状 + ピン) */
const SymbolBody = ({
  node,
  fill,
  label,
  labelOffset,
  showLabel,
  labelDragging,
  selected,
  labelHandlers,
  theme,
}: {
  node: LaidOutNode;
  fill?: string;
  label?: string;
  labelOffset: Point;
  showLabel: boolean;
  labelDragging?: boolean;
  selected: boolean;
  labelHandlers?: LabelHandlers;
  theme: ResolvedTheme;
}) => {
  const symbol = node.symbol!;
  const stroke = selected ? SELECT_COLOR : theme.nodeStroke;
  // 向きの変換(反転 → 回転の順に適用)。元サイズはシンボル定義のもの
  const o = node.orient;
  const ow = symbol.width;
  const oh = symbol.height;
  const rot =
    o?.r === 90
      ? `translate(${oh} 0) rotate(90)`
      : o?.r === 180
        ? `translate(${ow} ${oh}) rotate(180)`
        : o?.r === 270
          ? `translate(0 ${ow}) rotate(270)`
          : '';
  const flip = o?.fx ? `translate(${ow} 0) scale(-1 1)` : '';
  const transform = `${rot} ${flip}`.trim() || undefined;
  return (
    <>
      <g transform={transform}>
        <SymbolShapes
          symbol={symbol}
          fill={fill ?? theme.nodeFill}
          stroke={stroke}
          strokeWidth={selected ? theme.nodeStrokeWidth + 0.9 : theme.nodeStrokeWidth}
        />
      </g>
      {showLabel && labelDragging && (
        <LeaderLine from={{ x: labelOffset.x, y: -5 + labelOffset.y }} to={{ x: 0, y: 0 }} />
      )}
      {showLabel && (
        <text x={labelOffset.x} y={-5 + labelOffset.y} fontSize={9} fill="#888" {...labelHandlers}>
          {label ?? node.name}
        </text>
      )}
      {node.ports.map((p) => (
        <circle key={p.name} cx={p.x} cy={p.y} r={1.6} fill="#333" />
      ))}
    </>
  );
};

/** 展開表示コンテナ(内部ノードは別途描画される) */
const ContainerBody = ({
  node,
  fill,
  label,
  labelOffset,
  showLabel,
  labelDragging,
  selected,
  labelHandlers,
  theme,
}: {
  node: LaidOutNode;
  fill?: string;
  label?: string;
  labelOffset: Point;
  showLabel: boolean;
  labelDragging?: boolean;
  selected: boolean;
  labelHandlers?: LabelHandlers;
  theme: ResolvedTheme;
}) => (
  <>
    <rect
      width={node.width}
      height={node.height}
      fill={fill ?? '#f7f9fb'}
      stroke={selected ? SELECT_COLOR : theme.nodeStroke}
      strokeWidth={selected ? theme.nodeStrokeWidth + 1 : theme.nodeStrokeWidth}
      rx={4}
    />
    {showLabel && labelDragging && (
      <LeaderLine from={{ x: 8 + labelOffset.x, y: 12 + labelOffset.y }} to={{ x: 0, y: 0 }} />
    )}
    {showLabel && (
      <text
        x={8 + labelOffset.x}
        y={12 + labelOffset.y}
        dy="0.35em"
        fontSize={10}
        fontWeight={600}
        fill="#556"
        {...labelHandlers}
      >
        {label ?? node.name}
      </text>
    )}
    <text x={node.width - 8} y={12} dy="0.35em" textAnchor="end" fontSize={9} fill="#99a">
      {node.cellType}
    </text>
  </>
);

/** コンテナのポート丸 + ポート名ラベル(配線より前面に描くため本体と分離) */
const ContainerPorts = ({
  node,
  portLabelOffsets,
  draggingPort,
  portLabelHandlers,
  portPosDragY,
  onPortPointerDown,
  onPortDoubleClick,
}: {
  node: LaidOutNode;
  portLabelOffsets?: Record<string, Point>;
  draggingPort?: string;
  portLabelHandlers?: (portName: string) => LabelHandlers | undefined;
  /** ドラッグ中のポート名 → 一時 y */
  portPosDragY?: { port: string; y: number };
  onPortPointerDown?: (node: LaidOutNode, portName: string, e: React.PointerEvent<SVGElement>) => void;
  onPortDoubleClick?: (node: LaidOutNode, portName: string) => void;
}) => (
  <>
    {node.ports.map((p) => {
      const off = portLabelOffsets?.[p.name] ?? { x: 0, y: 0 };
      const ghostY = portPosDragY?.port === p.name ? portPosDragY.y : undefined;
      return (
        <g key={p.name} transform={`translate(${p.x}, ${p.y})`}>
          <circle r={2} fill="#333" />
          {onPortPointerDown && (
            // つかみやすいよう透明の大きめ円をヒット領域にする
            <circle
              r={6}
              fill="transparent"
              style={{ cursor: 'ns-resize' }}
              onPointerDown={(e) => onPortPointerDown(node, p.name, e)}
              onDoubleClick={onPortDoubleClick ? () => onPortDoubleClick(node, p.name) : undefined}
            />
          )}
          {ghostY !== undefined && (
            <>
              <line
                x1={0}
                y1={0}
                x2={0}
                y2={ghostY - p.y}
                stroke="#999"
                strokeWidth={0.8}
                strokeDasharray="3 2"
              />
              <circle cy={ghostY - p.y} r={3} fill="none" stroke="#e6631c" strokeWidth={1.5} />
            </>
          )}
          {draggingPort === p.name && (
            <LeaderLine
              from={{ x: (p.side === 'west' ? 4 : -4) + off.x, y: -4 + off.y }}
              to={{ x: 0, y: 0 }}
            />
          )}
          {/* 配線と重ならないよう既定位置はポートの斜め上 */}
          <text
            x={(p.side === 'west' ? 4 : -4) + off.x}
            y={-4 + off.y}
            textAnchor={p.side === 'west' ? 'start' : 'end'}
            fontSize={8}
            fill="#555"
            {...portLabelHandlers?.(p.name)}
          >
            {p.name}
          </text>
        </g>
      );
    })}
  </>
);

const ModulePortBody = ({
  node,
  fill,
  label,
  selected,
  theme,
}: {
  node: LaidOutNode;
  fill?: string;
  label?: string;
  /** 矢羽の中央テキストはポート名そのものなので、位置固定・非表示対象外 */
  labelOffset?: Point;
  showLabel?: boolean;
  labelDragging?: boolean;
  selected: boolean;
  labelHandlers?: LabelHandlers;
  theme: ResolvedTheme;
}) => {
  const isInput = node.kind === 'modulePortIn';
  const o = node.orient ?? {};
  const rotated = (o.r ?? 0) % 180 !== 0;
  // 元(未回転)フレームの寸法
  const w0 = rotated ? node.height : node.width;
  const h0 = rotated ? node.width : node.height;
  // 入出力とも右向きの矢羽。入力は先端(東)、出力は末尾の平らな辺(西)が接続点
  const base: Point[] = [
    { x: 0, y: 0 },
    { x: w0 - 8, y: 0 },
    { x: w0, y: h0 / 2 },
    { x: w0 - 8, y: h0 },
    { x: 0, y: h0 },
  ];
  const pts = base.map((p) => orientPoint(p, w0, h0, o));
  const points = pts.map((p) => `${p.x},${p.y}`).join(' ');
  // ラベルは回転させず、最終フレームの中心に置く(未回転時は光学中心)
  const cx = o.r || o.fx ? node.width / 2 : (w0 - 8) / 2;
  const cy = node.height / 2;
  return (
    <>
      <polygon
        points={points}
        fill={fill ?? (isInput ? theme.portInFill : theme.portOutFill)}
        stroke={selected ? SELECT_COLOR : theme.nodeStroke}
        strokeWidth={selected ? theme.nodeStrokeWidth + 1 : theme.nodeStrokeWidth}
      />
      <text x={cx} y={cy} dy="0.35em" textAnchor="middle" fontSize={11} fill="#222">
        {label ?? node.label}
      </text>
    </>
  );
};

export const DiagramContents = ({
  diagram,
  styles,
  selection,
  dragPos,
  wpDrag,
  onNodePointerDown,
  onNodeDoubleClick,
  labelDrag,
  portLabelDrag,
  portPosDrag,
  widthLabelDrag,
  busMarkDrag,
  onEdgeClick,
  onLabelPointerDown,
  onLabelDoubleClick,
  onPortLabelPointerDown,
  onPortLabelDoubleClick,
  onPortPointerDown,
  onPortDoubleClick,
  onEdgePointerDown,
  onWaypointPointerDown,
  onWaypointDoubleClick,
  onWidthLabelPointerDown,
  onWidthLabelDoubleClick,
  onBusMarkPointerDown,
  onBusMarkDoubleClick,
}: {
  diagram: LaidOutDiagram;
  styles?: DiagramStyles;
  selection?: Selection;
  /** ドラッグ中ノード群の一時オフセット */
  dragPos?: { keys: string[]; dx: number; dy: number } | null;
  /** ドラッグ中ウェイポイントの一時経路 */
  wpDrag?: WaypointDrag | null;
  /** ドラッグ中ラベルの一時オフセット */
  labelDrag?: { key: string; x: number; y: number } | null;
  /** ドラッグ中ポート名ラベルの一時オフセット */
  portLabelDrag?: { key: string; port: string; x: number; y: number } | null;
  /** ドラッグ中コンテナポートの一時位置 */
  portPosDrag?: { key: string; port: string; y: number } | null;
  /** ドラッグ中ビット幅数字の一時オフセット */
  widthLabelDrag?: { netKey: string; routeKey: string; x: number; y: number } | null;
  /** ドラッグ中バス斜線マークの一時位置 */
  busMarkDrag?: { netKey: string; routeKey: string; d: number } | null;
} & Handlers) => {
  const nodeByKey = useMemo(
    () => new Map(diagram.nodes.map((n) => [n.key, n])),
    [diagram.nodes],
  );
  const theme = resolveTheme(styles?.theme);

  // 展開コンテナのドラッグでは内部ノード(key が "親/..." )も一緒に動かす
  const inDrag = (key: string): boolean =>
    !!dragPos && dragPos.keys.some((k) => key === k || key.startsWith(`${k}/`));
  const dragOffset = (key: string): Point =>
    inDrag(key) ? { x: dragPos!.dx, y: dragPos!.dy } : { x: 0, y: 0 };

  /** エッジ端点の絶対座標(ドラッグ中ノードは一時座標で計算) */
  const endpointAbs = (ref: EdgeNodeRef): Point | null => {
    const node = nodeByKey.get(ref.nodeKey);
    if (!node) return null;
    const off = dragOffset(node.key);
    const pos = { x: node.x + off.x, y: node.y + off.y };
    if (node.kind === 'cell') {
      const port = node.ports.find((p) => p.name === ref.port);
      return port ? { x: pos.x + port.x, y: pos.y + port.y } : null;
    }
    // 境界ポートのピン: 入力は矢羽の先端(東)、出力は末尾(西)。向きを反映する。
    // 埋め込みの点アンカー(hidden)は中心
    if (node.hidden) return { x: pos.x + node.width / 2, y: pos.y + node.height / 2 };
    const o = node.orient ?? {};
    const rotated = (o.r ?? 0) % 180 !== 0;
    const w0 = rotated ? node.height : node.width;
    const h0 = rotated ? node.width : node.height;
    const basePin =
      node.kind === 'modulePortIn' ? { x: w0, y: h0 / 2 } : { x: 0, y: h0 / 2 };
    const p = orientPoint(basePin, w0, h0, o);
    return { x: pos.x + p.x, y: pos.y + p.y };
  };

  /** 表示中の経路点列(手動経路があればそれを優先) */
  const displayedPts = (edge: LaidOutEdge): Point[] | null => {
    const netKey = edgeStyleKey(edge);
    const routeKey = edgeRouteKey(edge);
    const custom =
      wpDrag && wpDrag.netKey === netKey && wpDrag.routeKey === routeKey
        ? wpDrag.points
        : (styles?.netRoutes?.[netKey]?.[routeKey] ?? null);
    if (custom && custom.length > 0) {
      const a = endpointAbs(edge.from);
      const b = endpointAbs(edge.to);
      return a && b ? [a, ...custom, b] : null;
    }
    return edge.sections[0] ?? null;
  };

  // 分岐点ドット: 同一ネット・同一始点のエッジ群について、表示中の経路が
  // 実際に分かれる位置を計算する(手動経路にも追従し、古い分岐点は残らない)
  const junctionDots: { x: number; y: number; color: string }[] = [];
  {
    const groups = new Map<string, LaidOutEdge[]>();
    for (const e of diagram.edges) {
      if (e.stub) continue;
      if (dragPos && (inDrag(e.from.nodeKey) || inDrag(e.to.nodeKey))) continue;
      const gk = `${edgeStyleKey(e)}|${e.from.nodeKey}.${e.from.port ?? ''}`;
      const list = groups.get(gk);
      if (list) list.push(e);
      else groups.set(gk, [e]);
    }
    for (const [gk, list] of groups) {
      if (list.length < 2) continue;
      const netKey = gk.slice(0, gk.indexOf('|'));
      const color = styles?.netColors?.[netKey] ?? theme.edgeColor;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const A = displayedPts(list[i]);
          const B = displayedPts(list[j]);
          if (!A || !B) continue;
          const p = divergencePoint(A, B);
          if (!p) continue;
          if (!junctionDots.some((d) => Math.abs(d.x - p.x) < 1 && Math.abs(d.y - p.y) < 1)) {
            junctionDots.push({ x: p.x, y: p.y, color });
          }
        }
      }
    }
  }

  // ワイヤジャンプ: 異なるネットのエッジが交差する位置で、水平セグメント側が
  // 垂直セグメントを半円で飛び越える
  const hopsByEdge = new Map<string, Map<number, number[]>>();
  {
    const all = diagram.edges
      .map((e) => ({ e, pts: displayedPts(e), netKey: edgeStyleKey(e) }))
      .filter((x): x is { e: LaidOutEdge; pts: Point[]; netKey: string } => x.pts !== null);
    for (const me of all) {
      if (dragPos && (inDrag(me.e.from.nodeKey) || inDrag(me.e.to.nodeKey))) continue;
      let hops: Map<number, number[]> | undefined;
      for (let i = 0; i + 1 < me.pts.length; i++) {
        const a = me.pts[i];
        const b = me.pts[i + 1];
        if (Math.abs(a.y - b.y) > 0.5) continue; // 水平セグメントのみジャンプする
        const y = a.y;
        const x1 = Math.min(a.x, b.x);
        const x2 = Math.max(a.x, b.x);
        for (const other of all) {
          if (other.e.id === me.e.id || other.netKey === me.netKey) continue;
          for (let j = 0; j + 1 < other.pts.length; j++) {
            const c = other.pts[j];
            const d2 = other.pts[j + 1];
            if (Math.abs(c.x - d2.x) > 0.5) continue; // 相手は垂直セグメント
            const x = c.x;
            const yl = Math.min(c.y, d2.y);
            const yh = Math.max(c.y, d2.y);
            // 端点近傍(T 字接続)は除外し、内部で交差する場合のみ
            if (x > x1 + HOP_R && x < x2 - HOP_R && y > yl + 3 && y < yh - 3) {
              hops ??= new Map();
              const list = hops.get(i);
              if (list) list.push(x);
              else hops.set(i, [x]);
            }
          }
        }
      }
      if (hops) hopsByEdge.set(me.e.id, hops);
    }
  }

  return (
    <>
      {Object.entries(styles?.groups ?? {}).map(([gid, g]) => {
        const members = diagram.nodes.filter((n) => g.nodes.includes(n.key));
        if (members.length === 0) return null;
        const PAD = 10;
        const xs = members.map((n) => n.x + dragOffset(n.key).x);
        const ys = members.map((n) => n.y + dragOffset(n.key).y);
        const x0 = Math.min(...xs) - PAD;
        const y0 = Math.min(...ys) - PAD - 6;
        const x1 = Math.max(...members.map((n, i) => xs[i] + n.width)) + PAD;
        const y1 = Math.max(...members.map((n, i) => ys[i] + n.height)) + PAD;
        return (
          <g key={`group:${gid}`}>
            <rect
              x={x0}
              y={y0}
              width={x1 - x0}
              height={y1 - y0}
              fill="#8882"
              stroke="#999"
              strokeWidth={1}
              strokeDasharray="6 4"
              rx={6}
            />
            <text x={x0 + 6} y={y0 + 4} dy="0.6em" fontSize={9} fill="#777">
              {g.label ?? gid}
            </text>
          </g>
        );
      })}
      {/* 展開コンテナは内部配線より背面に描く */}
      {diagram.nodes.filter((n) => n.expanded).map((node) => renderNode(node))}
      {diagram.edges.map((edge) => {
        const netKey = edgeStyleKey(edge);
        const routeKey = edgeRouteKey(edge);
        const selected = selection?.kind === 'net' && selection.key === netKey;
        const color = selected ? SELECT_COLOR : (styles?.netColors?.[netKey] ?? theme.edgeColor);
        const width = (edge.bitWidth > 1 ? theme.edgeWidth * 2 : theme.edgeWidth) + (selected ? 0.8 : 0);

        // 手動経路(ドラッグ中はその一時経路)を優先
        const custom =
          wpDrag && wpDrag.netKey === netKey && wpDrag.routeKey === routeKey
            ? wpDrag.points
            : (styles?.netRoutes?.[netKey]?.[routeKey] ?? null);

        if (custom && custom.length > 0) {
          const a = endpointAbs(edge.from);
          const b = endpointAbs(edge.to);
          if (!a || !b) return null;
          const pts = [a, ...custom, b];
          const pointsAttr = pts.map((p) => `${p.x},${p.y}`).join(' ');
          return (
            <g key={edge.id}>
              <path
                d={pathWithHops(pts, hopsByEdge.get(edge.id) ?? new Map())}
                fill="none"
                stroke={color}
                strokeWidth={width}
              >
                <title>{`${edge.netName ?? edge.id}${edge.bitWidth > 1 ? ` [${edge.bitWidth}]` : ''}`}</title>
              </path>
              {onEdgeClick && (
                <polyline
                  points={pointsAttr}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={9}
                  style={{ cursor: 'pointer' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdgeClick(edge);
                  }}
                  onPointerDown={
                    selected && onEdgePointerDown
                      ? (e) => onEdgePointerDown(edge, pts, custom, e)
                      : undefined
                  }
                />
              )}
            </g>
          );
        }

        // ドラッグ中: 両端とも動くエッジは経路ごと平行移動、片側のみは直線で追従
        if (dragPos && inDrag(edge.from.nodeKey) && inDrag(edge.to.nodeKey)) {
          return edge.sections.map((points, i) => (
            <polyline
              key={`${edge.id}:${i}`}
              points={points.map((p) => `${p.x + dragPos.dx},${p.y + dragPos.dy}`).join(' ')}
              fill="none"
              stroke={color}
              strokeWidth={width}
              opacity={0.8}
            />
          ));
        }
        if (dragPos && (inDrag(edge.from.nodeKey) || inDrag(edge.to.nodeKey))) {
          const a = endpointAbs(edge.from);
          const b = endpointAbs(edge.to);
          if (!a || !b) return null;
          return (
            <line
              key={edge.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={color}
              strokeWidth={width}
              strokeDasharray="5 3"
              opacity={0.7}
            />
          );
        }
        return edge.sections.map((points, i) => {
          const pointsAttr = points.map((p) => `${p.x},${p.y}`).join(' ');
          return (
            <g key={`${edge.id}:${i}`}>
              <path
                d={pathWithHops(points, (i === 0 ? hopsByEdge.get(edge.id) : undefined) ?? new Map())}
                fill="none"
                stroke={color}
                strokeWidth={width}
              >
                <title>{`${edge.netName ?? edge.id}${edge.bitWidth > 1 ? ` [${edge.bitWidth}]` : ''}`}</title>
              </path>
              {onEdgeClick && (
                // クリック判定用の透明な太線
                <polyline
                  points={pointsAttr}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={9}
                  style={{ cursor: 'pointer' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdgeClick(edge);
                  }}
                  onPointerDown={
                    selected && onEdgePointerDown
                      ? (e) => onEdgePointerDown(edge, points, [], e)
                      : undefined
                  }
                />
              )}
            </g>
          );
        });
      })}
      {/* 斜線マーク・幅ラベル・ウェイポイントハンドルは全エッジのヒット線より
          前面に描き、選択中エッジへの操作が他エッジに奪われないようにする */}
      {diagram.edges.map((edge) => {
        if (dragPos && (inDrag(edge.from.nodeKey) || inDrag(edge.to.nodeKey))) return null;
        const netKey = edgeStyleKey(edge);
        const routeKey = edgeRouteKey(edge);
        const selected = selection?.kind === 'net' && selection.key === netKey;
        const color = selected ? SELECT_COLOR : (styles?.netColors?.[netKey] ?? theme.edgeColor);
        const custom =
          wpDrag && wpDrag.netKey === netKey && wpDrag.routeKey === routeKey
            ? wpDrag.points
            : (styles?.netRoutes?.[netKey]?.[routeKey] ?? null);
        const pts = displayedPts(edge);
        if (!pts) return null;

        const storedMark = styles?.netBusMarks?.[netKey]?.[routeKey];
        const markD =
          busMarkDrag && busMarkDrag.netKey === netKey && busMarkDrag.routeKey === routeKey
            ? busMarkDrag.d
            : storedMark?.d;
        const labelDragging =
          !!widthLabelDrag &&
          widthLabelDrag.netKey === netKey &&
          widthLabelDrag.routeKey === routeKey;
        const labelOff = labelDragging
          ? widthLabelDrag!
          : (styles?.netWidthLabelOffsets?.[netKey]?.[routeKey] ?? { x: 0, y: 0 });
        const base = pts[0];

        return (
          <g key={`marks:${edge.id}`}>
            {edge.bitWidth > 1 && !edge.stub && (
              <>
                <BusMark
                  pts={pts}
                  color={color}
                  d={markD}
                  flip={storedMark?.flip}
                  onPointerDown={
                    onBusMarkPointerDown
                      ? (e) => onBusMarkPointerDown(edge, pts, e)
                      : undefined
                  }
                  onDoubleClick={
                    onBusMarkDoubleClick ? () => onBusMarkDoubleClick(edge) : undefined
                  }
                />
                {labelDragging && (
                  <LeaderLine
                    from={{ x: base.x + 6 + labelOff.x, y: base.y - 8 + labelOff.y }}
                    to={base}
                  />
                )}
                <text
                  x={base.x + 6 + labelOff.x}
                  y={base.y - 8 + labelOff.y}
                  fontSize={8}
                  fill={color}
                  style={onWidthLabelPointerDown ? { cursor: 'move' } : undefined}
                  onPointerDown={
                    onWidthLabelPointerDown ? (e) => onWidthLabelPointerDown(edge, e) : undefined
                  }
                  onDoubleClick={
                    onWidthLabelDoubleClick ? () => onWidthLabelDoubleClick(edge) : undefined
                  }
                >
                  {edge.bitWidth}
                </text>
              </>
            )}
            {selected &&
              custom &&
              custom.map((p, i) => (
                <circle
                  key={i}
                  cx={p.x}
                  cy={p.y}
                  r={3.5}
                  fill="#fff"
                  stroke={SELECT_COLOR}
                  strokeWidth={1.5}
                  style={{ cursor: 'move' }}
                  onPointerDown={
                    onWaypointPointerDown
                      ? (e) => onWaypointPointerDown(edge, i, custom, e)
                      : undefined
                  }
                  onDoubleClick={
                    onWaypointDoubleClick ? () => onWaypointDoubleClick(edge, i, custom) : undefined
                  }
                />
              ))}
          </g>
        );
      })}
      {junctionDots.map((d, i) => (
        <circle
          key={`junction:${i}`}
          cx={d.x}
          cy={d.y}
          r={2.4}
          fill={d.color}
          pointerEvents="none"
        />
      ))}
      {wpDrag?.guides?.map((g, i) => (
        <line
          key={`guide:${i}`}
          x1={g.a.x}
          y1={g.a.y}
          x2={g.b.x}
          y2={g.b.y}
          stroke="#4a90d9"
          strokeWidth={0.8}
          strokeDasharray="4 3"
          pointerEvents="none"
        />
      ))}
      {diagram.nodes.filter((n) => !n.expanded && !n.hidden).map((node) => renderNode(node))}
      {/* コンテナのポート丸・ポート名は配線類より前面に描く */}
      {diagram.nodes
        .filter((n) => n.expanded)
        .map((node) => {
          const off = dragOffset(node.key);
          const offsets = {
            ...styles?.portLabelOffsets?.[node.key],
            ...(portLabelDrag?.key === node.key
              ? { [portLabelDrag.port]: { x: portLabelDrag.x, y: portLabelDrag.y } }
              : {}),
          };
          const handlers = onPortLabelPointerDown
            ? (portName: string): LabelHandlers => ({
                onPointerDown: (e) => onPortLabelPointerDown(node, portName, e),
                onDoubleClick: onPortLabelDoubleClick
                  ? () => onPortLabelDoubleClick(node, portName)
                  : undefined,
                style: { cursor: 'move' },
              })
            : undefined;
          return (
            <g key={`ports:${node.id}`} transform={`translate(${node.x + off.x}, ${node.y + off.y})`}>
              <ContainerPorts
                node={node}
                portLabelOffsets={offsets}
                draggingPort={portLabelDrag?.key === node.key ? portLabelDrag.port : undefined}
                portLabelHandlers={handlers}
                portPosDragY={
                  portPosDrag?.key === node.key
                    ? { port: portPosDrag.port, y: portPosDrag.y }
                    : undefined
                }
                onPortPointerDown={onPortPointerDown}
                onPortDoubleClick={onPortDoubleClick}
              />
            </g>
          );
        })}
    </>
  );

  function renderNode(node: LaidOutNode) {
    const off = dragOffset(node.key);
    const pos = { x: node.x + off.x, y: node.y + off.y };
    const selected = selection?.kind === 'node' && selection.keys.includes(node.key);
    const fill = styles?.nodeColors?.[node.key];
    const label = styles?.nodeLabels?.[node.key];
    const labelOffset =
      labelDrag?.key === node.key
        ? { x: labelDrag.x, y: labelDrag.y }
        : (styles?.nodeLabelOffsets?.[node.key] ?? { x: 0, y: 0 });
    const labelHandlers: LabelHandlers | undefined = onLabelPointerDown
      ? {
          onPointerDown: (e) => onLabelPointerDown(node, e),
          onDoubleClick: onLabelDoubleClick ? () => onLabelDoubleClick(node) : undefined,
          style: { cursor: 'move' },
        }
      : undefined;
    const showLabel =
      !styles?.hideNodeLabels && !styles?.nodeLabelHidden?.[node.key];
    const bodyProps = {
      node,
      fill,
      label,
      labelOffset,
      showLabel,
      labelDragging: labelDrag?.key === node.key,
      selected,
      labelHandlers,
      theme,
    };
    return (
      <g
        key={node.id}
        transform={`translate(${pos.x}, ${pos.y})`}
        style={onNodePointerDown ? { cursor: 'move' } : undefined}
        onPointerDown={onNodePointerDown ? (e) => onNodePointerDown(node, e) : undefined}
        onDoubleClick={onNodeDoubleClick ? () => onNodeDoubleClick(node) : undefined}
      >
        {node.kind !== 'cell' ? (
          <ModulePortBody {...bodyProps} />
        ) : node.expanded ? (
          <ContainerBody {...bodyProps} />
        ) : node.symbol ? (
          <SymbolBody {...bodyProps} />
        ) : (
          <CellBody {...bodyProps} />
        )}
      </g>
    );
  }
};

/** 点 p から線分 ab への距離 */
const distToSegment = (p: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const px = a.x + t * dx - p.x;
  const py = a.y + t * dy - p.y;
  return Math.hypot(px, py);
};

export interface GridSettings {
  show: boolean;
  snap: boolean;
  size: number;
}

export const SchematicView = ({
  diagram,
  styles,
  selection,
  grid,
  onSelect,
  onNodesMoved,
  onCellDoubleClick,
  onRouteChanged,
  onLabelMoved,
  onPortLabelMoved,
  onPortMoved,
  onWidthLabelMoved,
  onBusMarkChanged,
}: {
  diagram: LaidOutDiagram;
  styles?: DiagramStyles;
  selection?: Selection;
  grid?: GridSettings;
  /** ノード/ネットのクリック選択(null は選択解除) */
  onSelect?: (selection: Selection) => void;
  /** ノードのドラッグ確定時(スタイル文書へ保存する) */
  onNodesMoved?: (moves: { key: string; x: number; y: number }[]) => void;
  /** セルのダブルクリック(階層下降に使う) */
  onCellDoubleClick?: (node: LaidOutNode) => void;
  /** ウェイポイント編集の確定(points が空なら経路削除) */
  onRouteChanged?: (netKey: string, routeKey: string, points: Point[]) => void;
  /** ラベル位置の確定(null でリセット) */
  onLabelMoved?: (key: string, offset: Point | null) => void;
  /** コンテナポート名ラベル位置の確定(null でリセット) */
  onPortLabelMoved?: (key: string, portName: string, offset: Point | null) => void;
  /** コンテナ境界ポート位置の確定(辺に沿った座標。null で自動位置へ) */
  onPortMoved?: (key: string, portName: string, y: number | null) => void;
  /** ビット幅数字位置の確定(null でリセット) */
  onWidthLabelMoved?: (netKey: string, routeKey: string, offset: Point | null) => void;
  /** バス斜線マークの調整確定 */
  onBusMarkChanged?: (netKey: string, routeKey: string, mark: { d?: number; flip?: boolean }) => void;
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [dragPos, setDragPos] = useState<{ keys: string[]; dx: number; dy: number } | null>(null);
  const [wpDrag, setWpDrag] = useState<WaypointDrag | null>(null);
  const [labelDrag, setLabelDrag] = useState<{ key: string; x: number; y: number } | null>(null);
  const [portLabelDrag, setPortLabelDrag] = useState<{
    key: string;
    port: string;
    x: number;
    y: number;
  } | null>(null);
  const [portPosDrag, setPortPosDrag] = useState<{
    key: string;
    port: string;
    y: number;
  } | null>(null);
  const [widthLabelDrag, setWidthLabelDrag] = useState<{
    netKey: string;
    routeKey: string;
    x: number;
    y: number;
  } | null>(null);
  const [busMarkDrag, setBusMarkDrag] = useState<{
    netKey: string;
    routeKey: string;
    d: number;
  } | null>(null);
  const panState = useRef<{ startX: number; startY: number; viewX: number; viewY: number } | null>(
    null,
  );
  const dragState = useRef<{
    keys: string[];
    grabbed: string;
    shift: boolean;
    alt: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const wpState = useRef<WaypointDrag | null>(null);
  const labelState = useRef<{
    key: string;
    shift: boolean;
    alt: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const portLabelState = useRef<{
    key: string;
    port: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const portPosState = useRef<{
    key: string;
    port: string;
    startY: number;
    origY: number;
    maxY: number;
  } | null>(null);
  const widthLabelState = useRef<{
    netKey: string;
    routeKey: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const busMarkState = useRef<{
    netKey: string;
    routeKey: string;
    pts: Point[];
  } | null>(null);

  const toWorld = useCallback(
    (e: { clientX: number; clientY: number }): Point => {
      const rect = svgRef.current!.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left - view.x) / view.scale,
        y: (e.clientY - rect.top - view.y) / view.scale,
      };
    },
    [view],
  );

  const snapValue = useCallback(
    (v: number): number => (grid?.snap ? Math.round(v / grid.size) * grid.size : v),
    [grid],
  );
  const nodeByKey = useMemo(() => new Map(diagram.nodes.map((n) => [n.key, n])), [diagram.nodes]);

  /** ノードキー → 所属グループのメンバー一覧 */
  const groupOfNode = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const g of Object.values(styles?.groups ?? {})) {
      for (const k of g.nodes) m.set(k, g.nodes);
    }
    return m;
  }, [styles?.groups]);

  /** エッジ端点の絶対座標(ウェイポイント編集用。ノードは静止している前提) */
  const endpointAbs = useCallback(
    (ref: EdgeNodeRef): Point | null => {
      const node = nodeByKey.get(ref.nodeKey);
      if (!node) return null;
      if (node.kind === 'cell') {
        const port = node.ports.find((p) => p.name === ref.port);
        return port ? { x: node.x + port.x, y: node.y + port.y } : null;
      }
      if (node.hidden) return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
      const o = node.orient ?? {};
      const rotated = (o.r ?? 0) % 180 !== 0;
      const w0 = rotated ? node.height : node.width;
      const h0 = rotated ? node.width : node.height;
      const basePin =
        node.kind === 'modulePortIn' ? { x: w0, y: h0 / 2 } : { x: 0, y: h0 / 2 };
      const p = orientPoint(basePin, w0, h0, o);
      return { x: node.x + p.x, y: node.y + p.y };
    },
    [nodeByKey],
  );

  /**
   * ウェイポイントのスナップ。
   * 1) 直交ガイド: エッジ両端ポート・隣のウェイポイントと X/Y が揃う位置へ吸着
   * 2) 残った軸をグリッドへ吸着
   * Alt 押下中はどちらも無効。
   */
  const snapWaypoint = useCallback(
    (raw: Point, wp: WaypointDrag, alt: boolean): { p: Point; guides: { a: Point; b: Point }[] } => {
      if (alt) return { p: raw, guides: [] };
      const prev = wp.index > 0 ? wp.points[wp.index - 1] : wp.anchorA;
      const next = wp.index < wp.points.length - 1 ? wp.points[wp.index + 1] : wp.anchorB;
      const cands = [prev, next, wp.anchorA, wp.anchorB].filter((c): c is Point => c !== null);
      const th = 8 / view.scale;
      let bestX: Point | null = null;
      let bestY: Point | null = null;
      for (const c of cands) {
        if (Math.abs(raw.x - c.x) < (bestX ? Math.abs(raw.x - bestX.x) : th)) bestX = c;
        if (Math.abs(raw.y - c.y) < (bestY ? Math.abs(raw.y - bestY.y) : th)) bestY = c;
      }
      const p = {
        x: bestX ? bestX.x : snapValue(raw.x),
        y: bestY ? bestY.y : snapValue(raw.y),
      };
      const guides: { a: Point; b: Point }[] = [];
      if (bestX) guides.push({ a: bestX, b: p });
      if (bestY) guides.push({ a: bestY, b: p });
      return { p, guides };
    },
    [snapValue, view.scale],
  );

  const onWheel = useCallback((e: React.WheelEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setView((v) => {
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const scale = Math.min(8, Math.max(0.1, v.scale * factor));
      // マウス位置を不動点にしてズーム
      const wx = (mx - v.x) / v.scale;
      const wy = (my - v.y) / v.scale;
      return { scale, x: mx - wx * scale, y: my - wy * scale };
    });
  }, []);

  const onNodePointerDown = useCallback(
    (node: LaidOutNode, e: React.PointerEvent<SVGGElement>) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      // 複数選択 or グループに含まれるノードをつかんだ場合はまとめて動かす
      // (Alt 押下時は単独で動かす)
      const keys =
        selection?.kind === 'node' && selection.keys.includes(node.key)
          ? selection.keys
          : !e.altKey && groupOfNode.has(node.key)
            ? groupOfNode.get(node.key)!
            : [node.key];
      dragState.current = {
        keys,
        grabbed: node.key,
        shift: e.shiftKey,
        alt: e.altKey,
        startX: e.clientX,
        startY: e.clientY,
        origX: node.x,
        origY: node.y,
      };
    },
    [groupOfNode, selection],
  );

  const onLabelPointerDown = useCallback(
    (node: LaidOutNode, e: React.PointerEvent<SVGTextElement>) => {
      if (!onLabelMoved) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const off = styles?.nodeLabelOffsets?.[node.key] ?? { x: 0, y: 0 };
      labelState.current = {
        key: node.key,
        shift: e.shiftKey,
        alt: e.altKey,
        startX: e.clientX,
        startY: e.clientY,
        origX: off.x,
        origY: off.y,
      };
    },
    [onLabelMoved, styles],
  );

  const onLabelDoubleClick = useCallback(
    (node: LaidOutNode) => onLabelMoved?.(node.key, null),
    [onLabelMoved],
  );

  const onPortLabelPointerDown = useCallback(
    (node: LaidOutNode, portName: string, e: React.PointerEvent<SVGTextElement>) => {
      if (!onPortLabelMoved) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const off = styles?.portLabelOffsets?.[node.key]?.[portName] ?? { x: 0, y: 0 };
      portLabelState.current = {
        key: node.key,
        port: portName,
        startX: e.clientX,
        startY: e.clientY,
        origX: off.x,
        origY: off.y,
      };
    },
    [onPortLabelMoved, styles],
  );

  const onPortLabelDoubleClick = useCallback(
    (node: LaidOutNode, portName: string) => onPortLabelMoved?.(node.key, portName, null),
    [onPortLabelMoved],
  );

  const onPortPointerDown = useCallback(
    (node: LaidOutNode, portName: string, e: React.PointerEvent<SVGElement>) => {
      if (!onPortMoved) return;
      e.stopPropagation();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      const port = node.ports.find((p) => p.name === portName);
      portPosState.current = {
        key: node.key,
        port: portName,
        startY: e.clientY,
        origY: port?.y ?? 0,
        maxY: node.height - 4,
      };
    },
    [onPortMoved],
  );

  const onPortDoubleClick = useCallback(
    (node: LaidOutNode, portName: string) => onPortMoved?.(node.key, portName, null),
    [onPortMoved],
  );

  const onWidthLabelPointerDown = useCallback(
    (edge: LaidOutEdge, e: React.PointerEvent<SVGTextElement>) => {
      if (!onWidthLabelMoved) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const netKey = edgeStyleKey(edge);
      const routeKey = edgeRouteKey(edge);
      const off = styles?.netWidthLabelOffsets?.[netKey]?.[routeKey] ?? { x: 0, y: 0 };
      widthLabelState.current = {
        netKey,
        routeKey,
        startX: e.clientX,
        startY: e.clientY,
        origX: off.x,
        origY: off.y,
      };
    },
    [onWidthLabelMoved, styles],
  );

  const onWidthLabelDoubleClick = useCallback(
    (edge: LaidOutEdge) => onWidthLabelMoved?.(edgeStyleKey(edge), edgeRouteKey(edge), null),
    [onWidthLabelMoved],
  );

  const onBusMarkPointerDown = useCallback(
    (edge: LaidOutEdge, displayedPts: Point[], e: React.PointerEvent<SVGElement>) => {
      if (!onBusMarkChanged) return;
      e.stopPropagation();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      busMarkState.current = {
        netKey: edgeStyleKey(edge),
        routeKey: edgeRouteKey(edge),
        pts: displayedPts,
      };
    },
    [onBusMarkChanged],
  );

  const onBusMarkDoubleClick = useCallback(
    (edge: LaidOutEdge) => {
      const netKey = edgeStyleKey(edge);
      const routeKey = edgeRouteKey(edge);
      const stored = styles?.netBusMarks?.[netKey]?.[routeKey];
      onBusMarkChanged?.(netKey, routeKey, { d: stored?.d, flip: !stored?.flip });
    },
    [onBusMarkChanged, styles],
  );

  /** 選択中エッジ上での押下: 最寄りセグメントにウェイポイントを挿入してドラッグ開始 */
  const onEdgePointerDown = useCallback(
    (edge: LaidOutEdge, displayedPts: Point[], custom: Point[], e: React.PointerEvent<SVGElement>) => {
      if (!onRouteChanged) return;
      e.stopPropagation();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      const p = toWorld(e);
      // displayedPts のセグメントのうち最寄りを探す。custom 経路の場合、
      // セグメント i は custom の挿入位置 i に対応する(先頭は始点ポート)
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i + 1 < displayedPts.length; i++) {
        const d = distToSegment(p, displayedPts[i], displayedPts[i + 1]);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      const insertAt = custom.length > 0 ? Math.min(best, custom.length) : 0;
      const points = [...custom.slice(0, insertAt), p, ...custom.slice(insertAt)];
      const drag: WaypointDrag = {
        netKey: edgeStyleKey(edge),
        routeKey: edgeRouteKey(edge),
        points,
        index: insertAt,
        anchorA: endpointAbs(edge.from),
        anchorB: endpointAbs(edge.to),
        startX: e.clientX,
        startY: e.clientY,
      };
      wpState.current = drag;
      setWpDrag(drag);
    },
    [endpointAbs, onRouteChanged, toWorld],
  );

  const onWaypointPointerDown = useCallback(
    (edge: LaidOutEdge, index: number, custom: Point[], e: React.PointerEvent<SVGElement>) => {
      if (!onRouteChanged) return;
      e.stopPropagation();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      const drag: WaypointDrag = {
        netKey: edgeStyleKey(edge),
        routeKey: edgeRouteKey(edge),
        points: [...custom],
        index,
        anchorA: endpointAbs(edge.from),
        anchorB: endpointAbs(edge.to),
        startX: e.clientX,
        startY: e.clientY,
      };
      wpState.current = drag;
      setWpDrag(drag);
    },
    [endpointAbs, onRouteChanged],
  );

  const onWaypointDoubleClick = useCallback(
    (edge: LaidOutEdge, index: number, custom: Point[]) => {
      onRouteChanged?.(
        edgeStyleKey(edge),
        edgeRouteKey(edge),
        custom.filter((_, i) => i !== index),
      );
    },
    [onRouteChanged],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      (e.target as Element).setPointerCapture?.(e.pointerId);
      panState.current = { startX: e.clientX, startY: e.clientY, viewX: view.x, viewY: view.y };
    },
    [view.x, view.y],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const bmark = busMarkState.current;
      if (bmark) {
        const d = closestAlong(bmark.pts, toWorld(e));
        setBusMarkDrag({ netKey: bmark.netKey, routeKey: bmark.routeKey, d });
        return;
      }
      const wlbl = widthLabelState.current;
      if (wlbl) {
        setWidthLabelDrag({
          netKey: wlbl.netKey,
          routeKey: wlbl.routeKey,
          x: wlbl.origX + (e.clientX - wlbl.startX) / view.scale,
          y: wlbl.origY + (e.clientY - wlbl.startY) / view.scale,
        });
        return;
      }
      const ppos = portPosState.current;
      if (ppos) {
        const raw = ppos.origY + (e.clientY - ppos.startY) / view.scale;
        const y = Math.max(4, Math.min(ppos.maxY, e.altKey ? raw : snapValue(raw)));
        setPortPosDrag({ key: ppos.key, port: ppos.port, y });
        return;
      }
      const plbl = portLabelState.current;
      if (plbl) {
        setPortLabelDrag({
          key: plbl.key,
          port: plbl.port,
          x: plbl.origX + (e.clientX - plbl.startX) / view.scale,
          y: plbl.origY + (e.clientY - plbl.startY) / view.scale,
        });
        return;
      }
      const lbl = labelState.current;
      if (lbl) {
        setLabelDrag({
          key: lbl.key,
          x: lbl.origX + (e.clientX - lbl.startX) / view.scale,
          y: lbl.origY + (e.clientY - lbl.startY) / view.scale,
        });
        return;
      }
      const wp = wpState.current;
      if (wp) {
        const { p, guides } = snapWaypoint(toWorld(e), wp, e.altKey);
        const points = wp.points.map((pt, i) => (i === wp.index ? p : pt));
        const drag = { ...wp, points, guides };
        wpState.current = drag;
        setWpDrag(drag);
        return;
      }
      const drag = dragState.current;
      if (drag) {
        if (!onNodesMoved) return;
        // つかんだノードの移動先をスナップし、その差分を全体へ適用する(Alt で無効)
        const sv = e.altKey ? (v: number) => v : snapValue;
        const tx = sv(drag.origX + (e.clientX - drag.startX) / view.scale);
        const ty = sv(drag.origY + (e.clientY - drag.startY) / view.scale);
        setDragPos({ keys: drag.keys, dx: tx - drag.origX, dy: ty - drag.origY });
        return;
      }
      const pan = panState.current;
      if (pan) {
        setView((v) => ({
          ...v,
          x: pan.viewX + e.clientX - pan.startX,
          y: pan.viewY + e.clientY - pan.startY,
        }));
      }
    },
    [onNodesMoved, snapValue, snapWaypoint, toWorld, view.scale],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const bmark = busMarkState.current;
      if (bmark) {
        const cur = busMarkDrag;
        if (cur) {
          const stored = styles?.netBusMarks?.[bmark.netKey]?.[bmark.routeKey];
          onBusMarkChanged?.(bmark.netKey, bmark.routeKey, { d: cur.d, flip: stored?.flip });
        }
        busMarkState.current = null;
        setBusMarkDrag(null);
        return;
      }
      const wlbl = widthLabelState.current;
      if (wlbl) {
        if (Math.abs(e.clientX - wlbl.startX) + Math.abs(e.clientY - wlbl.startY) > 2) {
          onWidthLabelMoved?.(wlbl.netKey, wlbl.routeKey, {
            x: wlbl.origX + (e.clientX - wlbl.startX) / view.scale,
            y: wlbl.origY + (e.clientY - wlbl.startY) / view.scale,
          });
        }
        widthLabelState.current = null;
        setWidthLabelDrag(null);
        return;
      }
      const ppos = portPosState.current;
      if (ppos) {
        if (Math.abs(e.clientY - ppos.startY) > 2) {
          const raw = ppos.origY + (e.clientY - ppos.startY) / view.scale;
          const y = Math.max(4, Math.min(ppos.maxY, e.altKey ? raw : snapValue(raw)));
          onPortMoved?.(ppos.key, ppos.port, y);
        }
        portPosState.current = null;
        setPortPosDrag(null);
        return;
      }
      const plbl = portLabelState.current;
      if (plbl) {
        if (Math.abs(e.clientX - plbl.startX) + Math.abs(e.clientY - plbl.startY) > 2) {
          onPortLabelMoved?.(plbl.key, plbl.port, {
            x: plbl.origX + (e.clientX - plbl.startX) / view.scale,
            y: plbl.origY + (e.clientY - plbl.startY) / view.scale,
          });
        }
        portLabelState.current = null;
        setPortLabelDrag(null);
        return;
      }
      const lbl = labelState.current;
      if (lbl) {
        if (Math.abs(e.clientX - lbl.startX) + Math.abs(e.clientY - lbl.startY) > 2) {
          onLabelMoved?.(lbl.key, {
            x: lbl.origX + (e.clientX - lbl.startX) / view.scale,
            y: lbl.origY + (e.clientY - lbl.startY) / view.scale,
          });
        } else if (lbl.shift && selection?.kind === 'node') {
          // Shift+クリックは選択へのトグル追加(ノード本体のクリックと同じ)
          const keys = selection.keys.includes(lbl.key)
            ? selection.keys.filter((k) => k !== lbl.key)
            : [...selection.keys, lbl.key];
          onSelect?.(keys.length > 0 ? { kind: 'node', keys } : null);
        } else {
          // 無移動のラベルクリックはノード選択として扱う
          // (コミットしないことでダブルクリックのリセットも成立させる)
          const groupKeys = !lbl.alt ? groupOfNode.get(lbl.key) : undefined;
          onSelect?.({ kind: 'node', keys: groupKeys ?? [lbl.key] });
        }
        labelState.current = null;
        setLabelDrag(null);
        return;
      }
      const wp = wpState.current;
      if (wp) {
        // 動かしていなければコミットしない(クリック/ダブルクリック削除を成立させる)
        const moved =
          Math.abs(e.clientX - wp.startX) + Math.abs(e.clientY - wp.startY) > 2;
        if (moved) onRouteChanged?.(wp.netKey, wp.routeKey, wp.points);
      } else {
        const drag = dragState.current;
        if (drag) {
          const rawDx = (e.clientX - drag.startX) / view.scale;
          const rawDy = (e.clientY - drag.startY) / view.scale;
          // 動かなければ選択(Shift でトグル追加)、動いたら移動確定
          if (Math.abs(rawDx) <= 1 && Math.abs(rawDy) <= 1) {
            if (drag.shift && selection?.kind === 'node') {
              const keys = selection.keys.includes(drag.grabbed)
                ? selection.keys.filter((k) => k !== drag.grabbed)
                : [...selection.keys, drag.grabbed];
              onSelect?.(keys.length > 0 ? { kind: 'node', keys } : null);
            } else {
              // グループのメンバーはグループ全体を選択(Alt で単独選択)
              const groupKeys = !drag.alt ? groupOfNode.get(drag.grabbed) : undefined;
              onSelect?.({ kind: 'node', keys: groupKeys ?? [drag.grabbed] });
            }
          } else if (onNodesMoved) {
            const sv = e.altKey ? (v: number) => v : snapValue;
            const tx = sv(drag.origX + rawDx);
            const ty = sv(drag.origY + rawDy);
            const dx = tx - drag.origX;
            const dy = ty - drag.origY;
            const byKey = new Map(diagram.nodes.map((n) => [n.key, n]));
            onNodesMoved(
              drag.keys
                .map((key) => byKey.get(key))
                .filter((n) => n !== undefined)
                .map((n) => ({ key: n.key, x: n.x + dx, y: n.y + dy })),
            );
          }
        } else if (panState.current) {
          const moved =
            Math.abs(e.clientX - panState.current.startX) +
            Math.abs(e.clientY - panState.current.startY);
          // 背景のクリック(パンなし)は選択解除
          if (moved <= 2) onSelect?.(null);
        }
      }
      wpState.current = null;
      dragState.current = null;
      panState.current = null;
      labelState.current = null;
      portLabelState.current = null;
      portPosState.current = null;
      widthLabelState.current = null;
      busMarkState.current = null;
      setWpDrag(null);
      setDragPos(null);
      setLabelDrag(null);
      setPortLabelDrag(null);
      setPortPosDrag(null);
      setWidthLabelDrag(null);
      setBusMarkDrag(null);
    },
    [busMarkDrag, diagram.nodes, groupOfNode, onBusMarkChanged, onLabelMoved, onNodesMoved, onPortLabelMoved, onPortMoved, onRouteChanged, onSelect, onWidthLabelMoved, selection, snapValue, styles, view.scale],
  );

  const onEdgeClick = useCallback(
    (edge: LaidOutEdge) => onSelect?.({ kind: 'net', key: edgeStyleKey(edge) }),
    [onSelect],
  );

  return (
    <svg
      ref={svgRef}
      style={{
        width: '100%',
        height: '100%',
        background: '#fafafa',
        cursor: 'grab',
        userSelect: 'none',
      }}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {grid?.show && (
        <defs>
          <pattern
            id="grid-pattern"
            width={grid.size}
            height={grid.size}
            patternUnits="userSpaceOnUse"
          >
            <path
              d={`M ${grid.size} 0 L 0 0 0 ${grid.size}`}
              fill="none"
              stroke="#ddd"
              strokeWidth={0.5}
            />
          </pattern>
        </defs>
      )}
      <g transform={`translate(${view.x}, ${view.y}) scale(${view.scale})`}>
        {grid?.show && (
          <rect x={-20000} y={-20000} width={40000} height={40000} fill="url(#grid-pattern)" />
        )}
        <DiagramContents
          diagram={diagram}
          styles={styles}
          selection={selection}
          dragPos={dragPos}
          wpDrag={wpDrag}
          labelDrag={labelDrag}
          portLabelDrag={portLabelDrag}
          portPosDrag={portPosDrag}
          widthLabelDrag={widthLabelDrag}
          busMarkDrag={busMarkDrag}
          onNodePointerDown={onNodePointerDown}
          onNodeDoubleClick={onCellDoubleClick}
          onEdgeClick={onSelect ? onEdgeClick : undefined}
          onLabelPointerDown={onLabelMoved ? onLabelPointerDown : undefined}
          onLabelDoubleClick={onLabelMoved ? onLabelDoubleClick : undefined}
          onPortLabelPointerDown={onPortLabelMoved ? onPortLabelPointerDown : undefined}
          onPortLabelDoubleClick={onPortLabelMoved ? onPortLabelDoubleClick : undefined}
          onPortPointerDown={onPortMoved ? onPortPointerDown : undefined}
          onPortDoubleClick={onPortMoved ? onPortDoubleClick : undefined}
          onWidthLabelPointerDown={onWidthLabelMoved ? onWidthLabelPointerDown : undefined}
          onWidthLabelDoubleClick={onWidthLabelMoved ? onWidthLabelDoubleClick : undefined}
          onBusMarkPointerDown={onBusMarkChanged ? onBusMarkPointerDown : undefined}
          onBusMarkDoubleClick={onBusMarkChanged ? onBusMarkDoubleClick : undefined}
          onEdgePointerDown={onRouteChanged ? onEdgePointerDown : undefined}
          onWaypointPointerDown={onRouteChanged ? onWaypointPointerDown : undefined}
          onWaypointDoubleClick={onRouteChanged ? onWaypointDoubleClick : undefined}
        />
      </g>
    </svg>
  );
};
