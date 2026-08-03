/**
 * StyleDoc からレイアウト入力・描画スタイルへの変換。
 * ブラウザ UI(App)と CLI で同じ変換を共有し、出力のずれを防ぐ。
 */

import type { Point } from '../layout/layout';
import type { DiagramStyles } from '../components/SchematicView';
import {
  getModuleGroups,
  getModuleNets,
  getModuleNodes,
  type NodeStyle,
  type StyleDoc,
} from './styleDoc';

/** StyleDoc 由来のレイアウト入力(座標以外。座標は reconcileStyle が返す) */
export interface LayoutStyleInputs {
  /** 内部を展開表示するノードのキー集合 */
  expandedKeys: Set<string>;
  /** コンテナ境界ポートの位置調整: ノードキー → (ポート名 → 位置) */
  portPositions: Record<string, Record<string, number>>;
  /** ノードの向き(回転・反転) */
  orientations: Record<string, NonNullable<NodeStyle['orient']>>;
  /** セル個別のシンボル割付: ノードキー → シンボル ID */
  symbolOverrides: Record<string, string>;
}

export const layoutInputsFromStyle = (
  styleDoc: StyleDoc,
  moduleName: string,
): LayoutStyleInputs => {
  const nodes = getModuleNodes(styleDoc, moduleName) ?? {};
  const expandedKeys = new Set<string>();
  const portPositions: Record<string, Record<string, number>> = {};
  const orientations: Record<string, NonNullable<NodeStyle['orient']>> = {};
  const symbolOverrides: Record<string, string> = {};
  for (const [key, st] of Object.entries(nodes)) {
    if (st.expanded) expandedKeys.add(key);
    if (st.portPositions) portPositions[key] = st.portPositions;
    if (st.orient && (st.orient.r || st.orient.fx)) orientations[key] = st.orient;
    if (st.symbol) symbolOverrides[key] = st.symbol;
  }
  return { expandedKeys, portPositions, orientations, symbolOverrides };
};

export const diagramStylesFromStyle = (
  styleDoc: StyleDoc,
  moduleName: string,
  options?: { hideNodeLabels?: boolean },
): DiagramStyles => {
  const nodes = getModuleNodes(styleDoc, moduleName) ?? {};
  const nodeColors: Record<string, string> = {};
  const nodeLabels: Record<string, string> = {};
  const nodeLabelOffsets: Record<string, Point> = {};
  const portLabelOffsets: Record<string, Record<string, Point>> = {};
  const nodeLabelHidden: Record<string, boolean> = {};
  for (const [key, style] of Object.entries(nodes)) {
    if (style.color) nodeColors[key] = style.color;
    if (style.label) nodeLabels[key] = style.label;
    if (style.labelOffset) nodeLabelOffsets[key] = style.labelOffset;
    if (style.portLabelOffsets) portLabelOffsets[key] = style.portLabelOffsets;
    if (style.hideLabel) nodeLabelHidden[key] = true;
  }
  const netColors: Record<string, string> = {};
  const netRoutes: Record<string, Record<string, Point[]>> = {};
  const netWidthLabelOffsets: Record<string, Record<string, Point>> = {};
  const netBusMarks: Record<string, Record<string, { d?: number; flip?: boolean }>> = {};
  for (const [key, style] of Object.entries(getModuleNets(styleDoc, moduleName) ?? {})) {
    if (style.color) netColors[key] = style.color;
    if (style.routes && Object.keys(style.routes).length > 0) netRoutes[key] = style.routes;
    if (style.widthLabels && Object.keys(style.widthLabels).length > 0) {
      netWidthLabelOffsets[key] = style.widthLabels;
    }
    if (style.busMarks && Object.keys(style.busMarks).length > 0) {
      netBusMarks[key] = style.busMarks;
    }
  }
  return {
    nodeColors,
    netColors,
    nodeLabels,
    netRoutes,
    nodeLabelOffsets,
    portLabelOffsets,
    nodeLabelHidden,
    netWidthLabelOffsets,
    netBusMarks,
    theme: styleDoc.theme,
    hideNodeLabels: options?.hideNodeLabels ?? false,
    groups: getModuleGroups(styleDoc, moduleName),
  };
};
