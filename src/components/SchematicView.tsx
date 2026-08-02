/**
 * レイアウト済みダイアグラムの SVG 描画 + パン/ズーム + ノードのドラッグ移動。
 * DiagramContents は描画のみの純粋コンポーネントで、SVG エクスポートにも使う。
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import type { EdgeNodeRef, LaidOutDiagram, LaidOutNode, Point } from '../layout/layout';

interface NodeHandlers {
  onNodePointerDown?: (node: LaidOutNode, e: React.PointerEvent<SVGGElement>) => void;
  onNodeDoubleClick?: (node: LaidOutNode) => void;
}

const CellBody = ({ node }: { node: LaidOutNode }) => (
  <>
    <rect
      width={node.width}
      height={node.height}
      fill="#fff"
      stroke="#333"
      strokeWidth={1.5}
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

const ModulePortBody = ({ node }: { node: LaidOutNode }) => {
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
        fill={isInput ? '#e8f1fb' : '#fbeee8'}
        stroke="#333"
        strokeWidth={1.2}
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
  dragPos,
  onNodePointerDown,
  onNodeDoubleClick,
}: {
  diagram: LaidOutDiagram;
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
            stroke="#2266aa"
            strokeWidth={edge.bitWidth > 1 ? 2.5 : 1.2}
            strokeDasharray="5 3"
            opacity={0.7}
          />
        );
      }
      return edge.sections.map((points, i) => (
        <g key={`${edge.id}:${i}`}>
          <polyline
            points={points.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke="#2266aa"
            strokeWidth={edge.bitWidth > 1 ? 2.5 : 1.2}
          >
            <title>{`${edge.netName ?? edge.id}${edge.bitWidth > 1 ? ` [${edge.bitWidth}]` : ''}`}</title>
          </polyline>
          {edge.bitWidth > 1 && (
            <text x={points[0].x + 6} y={points[0].y - 4} fontSize={8} fill="#2266aa">
              {edge.bitWidth}
            </text>
          )}
        </g>
      ));
    })}
    {diagram.nodes.map((node) => {
      const pos = dragPos?.key === node.key ? dragPos : node;
      return (
        <g
          key={node.id}
          transform={`translate(${pos.x}, ${pos.y})`}
          style={onNodePointerDown ? { cursor: 'move' } : undefined}
          onPointerDown={onNodePointerDown ? (e) => onNodePointerDown(node, e) : undefined}
          onDoubleClick={onNodeDoubleClick ? () => onNodeDoubleClick(node) : undefined}
        >
          {node.kind === 'cell' ? <CellBody node={node} /> : <ModulePortBody node={node} />}
        </g>
      );
    })}
  </>
  );
};

export const SchematicView = ({
  diagram,
  onNodeMoved,
  onCellDoubleClick,
}: {
  diagram: LaidOutDiagram;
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
      if (!onNodeMoved) return;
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
    [onNodeMoved],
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
    [view.scale],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const drag = dragState.current;
      if (drag && onNodeMoved) {
        const x = drag.origX + (e.clientX - drag.startX) / view.scale;
        const y = drag.origY + (e.clientY - drag.startY) / view.scale;
        // クリックとの区別: 実際に動いたときだけ確定する
        if (Math.abs(x - drag.origX) > 1 || Math.abs(y - drag.origY) > 1) {
          onNodeMoved(drag.key, x, y);
        }
      }
      dragState.current = null;
      panState.current = null;
      setDragPos(null);
    },
    [onNodeMoved, view.scale],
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
          dragPos={dragPos}
          onNodePointerDown={onNodeMoved ? onNodePointerDown : undefined}
          onNodeDoubleClick={onCellDoubleClick}
        />
      </g>
    </svg>
  );
};
