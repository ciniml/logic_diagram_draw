/**
 * レイアウト済みダイアグラムの SVG 描画 + パン/ズーム + ノードのドラッグ移動 + 選択。
 * DiagramContents は描画のみの純粋コンポーネントで、SVG エクスポートにも使う。
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import type { EdgeNodeRef, LaidOutDiagram, LaidOutEdge, LaidOutNode, Point } from '../layout/layout';

export type Selection = { kind: 'node'; key: string } | { kind: 'net'; key: string } | null;

/** エッジのスタイルキー(名前付きネットはネット名、無名はエッジ ID) */
export const edgeStyleKey = (edge: LaidOutEdge): string => edge.netName ?? edge.id;

export interface DiagramStyles {
  /** ノードキー → 塗り色 */
  nodeColors?: Record<string, string>;
  /** ネットキー → 配線色 */
  netColors?: Record<string, string>;
}

interface NodeHandlers {
  onNodePointerDown?: (node: LaidOutNode, e: React.PointerEvent<SVGGElement>) => void;
  onNodeDoubleClick?: (node: LaidOutNode) => void;
  onEdgeClick?: (edge: LaidOutEdge) => void;
}

const DEFAULT_EDGE_COLOR = '#2266aa';
const SELECT_COLOR = '#e6631c';

/** シンボル定義に基づく描画(ゲート形状 + ピン) */
const SymbolBody = ({ node, fill, selected }: { node: LaidOutNode; fill?: string; selected: boolean }) => {
  const symbol = node.symbol!;
  const stroke = selected ? SELECT_COLOR : '#333';
  return (
    <>
      {symbol.shapes.map((s, i) => {
        if (s.kind === 'path') {
          return (
            <path
              key={i}
              d={s.d}
              fill={s.fill ?? fill ?? '#fff'}
              stroke={s.stroke ?? stroke}
              strokeWidth={selected ? 2.4 : 1.5}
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
              strokeWidth={selected ? 2.4 : 1.5}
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
      <text x={0} y={-5} fontSize={9} fill="#888">
        {node.name}
      </text>
      {node.ports.map((p) => (
        <circle key={p.name} cx={p.x} cy={p.y} r={1.6} fill="#333" />
      ))}
    </>
  );
};

const CellBody = ({ node, fill, selected }: { node: LaidOutNode; fill?: string; selected: boolean }) => (
  <>
    <rect
      width={node.width}
      height={node.height}
      fill={fill ?? '#fff'}
      stroke={selected ? SELECT_COLOR : '#333'}
      strokeWidth={selected ? 2.5 : 1.5}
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
    <text x={0} y={-5} fontSize={9} fill="#888">
      {node.name}
    </text>
    {node.ports.map((p) => (
      <g key={p.name} transform={`translate(${p.x}, ${p.y})`}>
        <circle r={2} fill="#333" />
        <text
          x={p.side === 'west' ? 4 : -4}
          y={0}
          textAnchor={p.side === 'west' ? 'start' : 'end'}
          dominantBaseline="central"
          fontSize={8}
          fill="#555"
        >
          {p.name}
        </text>
      </g>
    ))}
  </>
);

const ModulePortBody = ({ node, fill, selected }: { node: LaidOutNode; fill?: string; selected: boolean }) => {
  const isInput = node.kind === 'modulePortIn';
  const w = node.width;
  const h = node.height;
  // 入力は右向き矢羽、出力は左側が凹んだ矢羽
  const points = isInput
    ? `0,0 ${w - 8},0 ${w},${h / 2} ${w - 8},${h} 0,${h}`
    : `8,0 ${w},0 ${w},${h} 8,${h} 0,${h / 2}`;
  return (
    <>
      <polygon
        points={points}
        fill={fill ?? (isInput ? '#e8f1fb' : '#fbeee8')}
        stroke={selected ? SELECT_COLOR : '#333'}
        strokeWidth={selected ? 2.4 : 1.2}
      />
      <text
        x={w / 2}
        y={h / 2}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={11}
        fill="#222"
      >
        {node.label}
      </text>
    </>
  );
};

export const DiagramContents = ({
  diagram,
  styles,
  selection,
  dragPos,
  onNodePointerDown,
  onNodeDoubleClick,
  onEdgeClick,
}: {
  diagram: LaidOutDiagram;
  styles?: DiagramStyles;
  selection?: Selection;
  /** ドラッグ中ノードの一時座標(key → 座標) */
  dragPos?: { key: string; x: number; y: number } | null;
} & NodeHandlers) => {
  const nodeByKey = useMemo(
    () => new Map(diagram.nodes.map((n) => [n.key, n])),
    [diagram.nodes],
  );

  /** エッジ端点の絶対座標(ドラッグ中ノードは一時座標で計算) */
  const endpointAbs = (ref: EdgeNodeRef): Point | null => {
    const node = nodeByKey.get(ref.nodeKey);
    if (!node) return null;
    const pos = dragPos?.key === node.key ? dragPos : node;
    if (node.kind === 'cell') {
      const port = node.ports.find((p) => p.name === ref.port);
      return port ? { x: pos.x + port.x, y: pos.y + port.y } : null;
    }
    // 境界ポートのピンは矢羽の先端(入力: 右端 / 出力: 左端)
    return node.kind === 'modulePortIn'
      ? { x: pos.x + node.width, y: pos.y + node.height / 2 }
      : { x: pos.x, y: pos.y + node.height / 2 };
  };

  return (
    <>
      {diagram.edges.map((edge) => {
        const key = edgeStyleKey(edge);
        const selected = selection?.kind === 'net' && selection.key === key;
        const color = selected ? SELECT_COLOR : (styles?.netColors?.[key] ?? DEFAULT_EDGE_COLOR);
        const width = (edge.bitWidth > 1 ? 2.5 : 1.2) + (selected ? 0.8 : 0);

        // ドラッグ中ノードに接続するエッジは、確定までポート間の直線で追従させる
        if (dragPos && (edge.from.nodeKey === dragPos.key || edge.to.nodeKey === dragPos.key)) {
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
              <polyline points={pointsAttr} fill="none" stroke={color} strokeWidth={width}>
                <title>{`${edge.netName ?? edge.id}${edge.bitWidth > 1 ? ` [${edge.bitWidth}]` : ''}`}</title>
              </polyline>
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
                />
              )}
              {edge.bitWidth > 1 && (
                <text x={points[0].x + 6} y={points[0].y - 4} fontSize={8} fill={color}>
                  {edge.bitWidth}
                </text>
              )}
            </g>
          );
        });
      })}
      {diagram.nodes.map((node) => {
        const pos = dragPos?.key === node.key ? dragPos : node;
        const selected = selection?.kind === 'node' && selection.key === node.key;
        const fill = styles?.nodeColors?.[node.key];
        return (
          <g
            key={node.id}
            transform={`translate(${pos.x}, ${pos.y})`}
            style={onNodePointerDown ? { cursor: 'move' } : undefined}
            onPointerDown={onNodePointerDown ? (e) => onNodePointerDown(node, e) : undefined}
            onDoubleClick={onNodeDoubleClick ? () => onNodeDoubleClick(node) : undefined}
          >
            {node.kind !== 'cell' ? (
              <ModulePortBody node={node} fill={fill} selected={selected} />
            ) : node.symbol ? (
              <SymbolBody node={node} fill={fill} selected={selected} />
            ) : (
              <CellBody node={node} fill={fill} selected={selected} />
            )}
          </g>
        );
      })}
    </>
  );
};

export const SchematicView = ({
  diagram,
  styles,
  selection,
  onSelect,
  onNodeMoved,
  onCellDoubleClick,
}: {
  diagram: LaidOutDiagram;
  styles?: DiagramStyles;
  selection?: Selection;
  /** ノード/ネットのクリック選択(null は選択解除) */
  onSelect?: (selection: Selection) => void;
  /** ノードのドラッグ確定時(スタイル文書へ保存する) */
  onNodeMoved?: (key: string, x: number, y: number) => void;
  /** セルのダブルクリック(階層下降に使う) */
  onCellDoubleClick?: (node: LaidOutNode) => void;
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [dragPos, setDragPos] = useState<{ key: string; x: number; y: number } | null>(null);
  const panState = useRef<{ startX: number; startY: number; viewX: number; viewY: number } | null>(
    null,
  );
  const dragState = useRef<{
    key: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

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
      dragState.current = {
        key: node.key,
        startX: e.clientX,
        startY: e.clientY,
        origX: node.x,
        origY: node.y,
      };
    },
    [],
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
      const drag = dragState.current;
      if (drag) {
        if (!onNodeMoved) return;
        setDragPos({
          key: drag.key,
          x: drag.origX + (e.clientX - drag.startX) / view.scale,
          y: drag.origY + (e.clientY - drag.startY) / view.scale,
        });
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
    [onNodeMoved, view.scale],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const drag = dragState.current;
      if (drag) {
        const dx = (e.clientX - drag.startX) / view.scale;
        const dy = (e.clientY - drag.startY) / view.scale;
        // 動かなければ選択、動いたら移動確定
        if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) {
          onSelect?.({ kind: 'node', key: drag.key });
        } else if (onNodeMoved) {
          onNodeMoved(drag.key, drag.origX + dx, drag.origY + dy);
        }
      } else if (panState.current) {
        const moved =
          Math.abs(e.clientX - panState.current.startX) +
          Math.abs(e.clientY - panState.current.startY);
        // 背景のクリック(パンなし)は選択解除
        if (moved <= 2) onSelect?.(null);
      }
      dragState.current = null;
      panState.current = null;
      setDragPos(null);
    },
    [onNodeMoved, onSelect, view.scale],
  );

  const onEdgeClick = useCallback(
    (edge: LaidOutEdge) => onSelect?.({ kind: 'net', key: edgeStyleKey(edge) }),
    [onSelect],
  );

  return (
    <svg
      ref={svgRef}
      style={{ width: '100%', height: '100%', background: '#fafafa', cursor: 'grab' }}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <g transform={`translate(${view.x}, ${view.y}) scale(${view.scale})`}>
        <DiagramContents
          diagram={diagram}
          styles={styles}
          selection={selection}
          dragPos={dragPos}
          onNodePointerDown={onNodePointerDown}
          onNodeDoubleClick={onCellDoubleClick}
          onEdgeClick={onSelect ? onEdgeClick : undefined}
        />
      </g>
    </svg>
  );
};
