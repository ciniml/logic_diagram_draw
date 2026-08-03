/**
 * スタイル文書: ネットリストとは別ファイルに保存する図の配置・見た目情報。
 * ネットリストを再生成しても、ここに保存した配置が維持される。
 *
 * キーはモジュール名 + ノードキー(セルはインスタンス名、モジュール境界
 * ポートは "port:<名前>")。ネットリスト側に存在しなくなったエントリは
 * 孤児としてそのまま保持する(名前変更後の復旧を容易にするため)。
 */

/**
 * ネットリスト再生成でセル名が変わったときの突き合わせ用ヒント。
 * Yosys の自動生成セル名(例: $add$counter.v:10$1)はソースの行番号が
 * 変わるだけで別名になるため、種別 + 接続ネット名で同一セルを推定する。
 */
export interface CellHint {
  type: string;
  /** 接続先ネット名(昇順・重複なし) */
  nets: string[];
}

export interface NodeStyle {
  /** 座標は未指定でもよい(色だけ付けたノードなど) */
  x?: number;
  y?: number;
  /** セル本体の塗り色 */
  color?: string;
  /** シンボル割付の個別指定(シンボル ID。'none' は箱を強制) */
  symbol?: string;
  /** 表示名(インスタンス名の代わりに表示する) */
  label?: string;
  /** ラベルの位置オフセット(既定位置からの相対) */
  labelOffset?: { x: number; y: number };
  /** ノード名ラベルを非表示にする */
  hideLabel?: boolean;
  /** 下位モジュールの内部を図中に展開表示する */
  expanded?: boolean;
  /** 向き: r = 時計回りの回転角、fx = 左右反転(回転前に適用) */
  orient?: { r?: 0 | 90 | 180 | 270; fx?: boolean };
  /** ポート名ラベルの位置オフセット(ポート基準・ノード相対) */
  portLabelOffsets?: Record<string, { x: number; y: number }>;
  /** 展開コンテナの境界ポート位置(辺に沿った座標、コンテナ相対) */
  portPositions?: Record<string, number>;
  hint?: CellHint;
}

/** ネット(配線)のスタイル。キーはネット名(無名ネットはエッジ ID) */
export interface NetStyle {
  color?: string;
  /**
   * 手動配線経路。キーはエッジ識別子(端点ノードキー + ポート名の組)、
   * 値は始点→終点の間に挟むウェイポイント列。
   */
  routes?: Record<string, { x: number; y: number }[]>;
  /** ビット幅数字の位置オフセット。キーは routes と同じエッジ識別子 */
  widthLabels?: Record<string, { x: number; y: number }>;
  /** バス斜線マークの調整。d は経路に沿った距離、flip で向きを反転 */
  busMarks?: Record<string, { d?: number; flip?: boolean }>;
}

/** ノードの視覚的グループ */
export interface GroupStyle {
  label?: string;
  nodes: string[];
}

export interface ModuleStyle {
  nodes: Record<string, NodeStyle>;
  nets?: Record<string, NetStyle>;
  groups?: Record<string, GroupStyle>;
}

/** 図全体の既定スタイル(個別指定があればそちらが優先) */
export interface DiagramTheme {
  nodeStrokeColor?: string;
  nodeFillColor?: string;
  nodeStrokeWidth?: number;
  edgeColor?: string;
  edgeWidth?: number;
  /** 入力ポートノード(矢羽)の塗り */
  portInFillColor?: string;
  /** 出力ポートノード(矢羽)の塗り */
  portOutFillColor?: string;
}

export interface StyleDoc {
  version: 1;
  modules: Record<string, ModuleStyle>;
  theme?: DiagramTheme;
}

export const emptyStyleDoc = (): StyleDoc => ({ version: 1, modules: {} });

export const getModuleNodes = (
  doc: StyleDoc,
  moduleName: string,
): Record<string, NodeStyle> | undefined => doc.modules[moduleName]?.nodes;

/** モジュールのノード配置をまとめて更新した新しい文書を返す */
export const withModuleNodes = (
  doc: StyleDoc,
  moduleName: string,
  nodes: Record<string, NodeStyle>,
): StyleDoc => ({
  ...doc,
  modules: {
    ...doc.modules,
    [moduleName]: {
      ...doc.modules[moduleName],
      nodes: { ...doc.modules[moduleName]?.nodes, ...nodes },
    },
  },
});

export const getModuleNets = (
  doc: StyleDoc,
  moduleName: string,
): Record<string, NetStyle> | undefined => doc.modules[moduleName]?.nets;

/** 1 ノードのスタイルへ部分更新を適用した新しい文書を返す */
export const withNodeStyle = (
  doc: StyleDoc,
  moduleName: string,
  key: string,
  patch: Partial<NodeStyle>,
): StyleDoc => {
  const mod = doc.modules[moduleName];
  return {
    ...doc,
    modules: {
      ...doc.modules,
      [moduleName]: {
        ...mod,
        nodes: { ...mod?.nodes, [key]: { ...mod?.nodes[key], ...patch } },
      },
    },
  };
};

/** 1 ネットのスタイルへ部分更新を適用した新しい文書を返す */
export const withNetStyle = (
  doc: StyleDoc,
  moduleName: string,
  netKey: string,
  patch: Partial<NetStyle>,
): StyleDoc => {
  const mod = doc.modules[moduleName];
  return {
    ...doc,
    modules: {
      ...doc.modules,
      [moduleName]: {
        ...mod,
        nodes: mod?.nodes ?? {},
        nets: { ...mod?.nets, [netKey]: { ...mod?.nets?.[netKey], ...patch } },
      },
    },
  };
};

export const getModuleGroups = (
  doc: StyleDoc,
  moduleName: string,
): Record<string, GroupStyle> | undefined => doc.modules[moduleName]?.groups;

/** グループ一覧をまるごと置き換えた新しい文書を返す */
export const withModuleGroups = (
  doc: StyleDoc,
  moduleName: string,
  groups: Record<string, GroupStyle> | undefined,
): StyleDoc => {
  const mod = doc.modules[moduleName];
  return {
    ...doc,
    modules: {
      ...doc.modules,
      [moduleName]: { ...mod, nodes: mod?.nodes ?? {}, groups },
    },
  };
};

/** 復旧された改名(from → to)をスタイル文書のキーへ反映した新しい文書を返す */
export const renameModuleNodes = (
  doc: StyleDoc,
  moduleName: string,
  renames: { from: string; to: string }[],
): StyleDoc => {
  const nodes = { ...doc.modules[moduleName]?.nodes };
  for (const { from, to } of renames) {
    if (from in nodes) {
      nodes[to] = nodes[from];
      delete nodes[from];
    }
  }
  return {
    ...doc,
    modules: { ...doc.modules, [moduleName]: { ...doc.modules[moduleName], nodes } },
  };
};

export const parseStyleDoc = (content: string): StyleDoc => {
  const json = JSON.parse(content) as Partial<StyleDoc>;
  if (json.version !== 1 || typeof json.modules !== 'object' || json.modules === null) {
    throw new Error('not a style document (expected {version: 1, modules: {...}})');
  }
  return {
    version: 1,
    modules: json.modules as Record<string, ModuleStyle>,
    theme: json.theme,
  };
};

export const serializeStyleDoc = (doc: StyleDoc): string => JSON.stringify(doc, null, 2) + '\n';
