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
  x: number;
  y: number;
  hint?: CellHint;
}

export interface ModuleStyle {
  nodes: Record<string, NodeStyle>;
}

export interface StyleDoc {
  version: 1;
  modules: Record<string, ModuleStyle>;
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
  return { version: 1, modules: json.modules as Record<string, ModuleStyle> };
};

export const serializeStyleDoc = (doc: StyleDoc): string => JSON.stringify(doc, null, 2) + '\n';
