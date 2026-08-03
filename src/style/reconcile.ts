/**
 * ネットリスト再生成後のスタイル突き合わせ。
 *
 * 1. まずノードキー(セル名 / port:<名前>)の完全一致で座標を引き当てる
 * 2. 一致しなかったスタイルエントリは、保存時のヒント(セル種別 + 接続ネット名)
 *    を使って改名されたセルを推定し、座標を引き継ぐ(復旧)
 * 3. それでも対応が取れないエントリは孤児として報告する(文書からは消さない)
 */

import { isConstantBit, type BitId, type Module } from '../netlist/model';
import { styleKeyOfCell, styleKeyOfModulePort } from '../layout/layout';
import type { CellHint, NodeStyle } from './styleDoc';

export interface ReconcileResult {
  /** レイアウトに渡す座標(復旧分は新しいセル名のキーで入る) */
  positions: Record<string, { x: number; y: number }>;
  /** ヒントで復旧できた改名: 旧スタイルキー → 新セルキー */
  recovered: { from: string; to: string }[];
  /** 対応が取れなかったスタイルキー */
  orphans: string[];
}

/** 現在のモジュールから、セルごとのマッチングヒントを計算する */
export const computeCellHints = (module: Module): Map<string, CellHint> => {
  const bitNames = new Map<BitId, string>();
  for (const net of module.netNames) {
    for (const bit of net.bits) {
      if (!isConstantBit(bit) && !bitNames.has(bit)) bitNames.set(bit, net.name);
    }
  }
  const hints = new Map<string, CellHint>();
  for (const cell of module.cells) {
    const nets = new Set<string>();
    for (const port of cell.ports) {
      for (const bit of port.bits) {
        if (isConstantBit(bit)) continue;
        const name = bitNames.get(bit);
        if (name !== undefined) nets.add(name);
      }
    }
    hints.set(styleKeyOfCell(cell.name), { type: cell.type, nets: [...nets].sort() });
  }
  return hints;
};

const jaccard = (a: string[], b: string[]): number => {
  if (a.length === 0 && b.length === 0) return 0;
  const setB = new Set(b);
  const inter = a.filter((x) => setB.has(x)).length;
  return inter / (a.length + b.length - inter);
};

/** 復旧とみなすネット名一致度の下限 */
const MATCH_THRESHOLD = 0.5;

export const reconcileStyle = (
  module: Module,
  styleNodes: Record<string, NodeStyle>,
): ReconcileResult => {
  const currentKeys = new Set<string>([
    ...module.cells.map((c) => styleKeyOfCell(c.name)),
    ...module.ports.map((p) => styleKeyOfModulePort(p.name)),
  ]);

  const positions: Record<string, { x: number; y: number }> = {};
  const unmatchedStyle: [string, NodeStyle][] = [];
  for (const [key, style] of Object.entries(styleNodes)) {
    // 展開コンテナの内部ノード(key = "親/子")は、親が存在すればそのまま通す
    // (孤児判定・改名復旧の対象にはしない)
    if (key.includes('/')) {
      const parent = key.slice(0, key.indexOf('/'));
      if (currentKeys.has(parent) && style.x !== undefined && style.y !== undefined) {
        positions[key] = { x: style.x, y: style.y };
      }
      continue;
    }
    if (currentKeys.has(key)) {
      if (style.x !== undefined && style.y !== undefined) {
        positions[key] = { x: style.x, y: style.y };
      }
    } else unmatchedStyle.push([key, style]);
  }

  // ヒントによる復旧: 「座標が未割当のセル」×「ヒント付き孤児」の全組み合わせを
  // スコアリングし、良い順に貪欲に割り当てる
  const hints = computeCellHints(module);
  const freeCells = [...hints.keys()].filter((key) => !(key in positions));
  const candidates: { from: string; to: string; style: NodeStyle; score: number }[] = [];
  for (const [from, style] of unmatchedStyle) {
    if (!style.hint) continue;
    for (const to of freeCells) {
      const hint = hints.get(to)!;
      if (hint.type !== style.hint.type) continue;
      const score = jaccard(style.hint.nets, hint.nets);
      if (score >= MATCH_THRESHOLD) candidates.push({ from, to, style, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const recovered: { from: string; to: string }[] = [];
  const usedFrom = new Set<string>();
  const usedTo = new Set<string>();
  for (const c of candidates) {
    if (usedFrom.has(c.from) || usedTo.has(c.to)) continue;
    usedFrom.add(c.from);
    usedTo.add(c.to);
    if (c.style.x !== undefined && c.style.y !== undefined) {
      positions[c.to] = { x: c.style.x, y: c.style.y };
    }
    recovered.push({ from: c.from, to: c.to });
  }

  const orphans = unmatchedStyle.map(([key]) => key).filter((key) => !usedFrom.has(key));
  return { positions, recovered, orphans };
};
