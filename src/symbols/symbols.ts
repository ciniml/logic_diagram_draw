/**
 * セル種別 → 描画シンボルの割付(MVP 版)。
 * 現状は「箱 + 中央ラベル」のみ。将来はシンボルライブラリ(形状 + ピン定義)
 * とユーザー定義の割付テーブルに置き換える。
 */

export interface CellSymbol {
  /** 箱の中央に表示するラベル */
  label: string;
  /** 型名をそのまま表示するか(下位モジュール等) */
  showTypeName: boolean;
}

/** IEC 風の演算子ラベル */
const PRIMITIVE_LABELS: Record<string, string> = {
  $and: '&',
  $logic_and: '&',
  $or: '≥1',
  $logic_or: '≥1',
  $xor: '=1',
  $xnor: '=1̅',
  $not: '1',
  $logic_not: '1',
  $mux: 'MUX',
  $pmux: 'PMUX',
  $add: '+',
  $sub: '−',
  $mul: '×',
  $eq: '=',
  $ne: '≠',
  $lt: '<',
  $le: '≤',
  $gt: '>',
  $ge: '≥',
  $dff: 'DFF',
  $dffe: 'DFFE',
  $adff: 'ADFF',
  $sdff: 'SDFF',
  $sdffe: 'SDFFE',
  $memrd: 'MEM',
  $memwr: 'MEM',
  $mem: 'MEM',
};

export const resolveSymbol = (cellType: string): CellSymbol => {
  const label = PRIMITIVE_LABELS[cellType];
  if (label) return { label, showTypeName: false };
  // 未知のプリミティブ($ 始まり)は型名をラベルに、下位モジュールも型名表示
  return { label: cellType.replace(/^\$/, ''), showTypeName: true };
};
