/**
 * セル種別 → 描画シンボルの割付。
 *
 * SymbolDef は形状(SVG プリミティブ)+ ピン定義(名前・固定座標)の純データで、
 * 将来ユーザー定義シンボルライブラリ(JSON)やシンボルエディタにそのまま拡張できる。
 * セルのポート名集合がシンボルのピン名集合と一致する場合のみ適用し、
 * 一致しないセル・下位モジュールは「箱 + ラベル」にフォールバックする。
 */

export type SymbolShape =
  | { kind: 'path'; d: string; fill?: string; stroke?: string }
  | { kind: 'circle'; cx: number; cy: number; r: number; fill?: string }
  | { kind: 'text'; x: number; y: number; text: string; fontSize?: number; anchor?: 'start' | 'middle' | 'end' };

export type PinSide = 'west' | 'east' | 'north' | 'south';

export interface SymbolPin {
  name: string;
  x: number;
  y: number;
  side: PinSide;
}

export interface SymbolDef {
  id: string;
  width: number;
  height: number;
  shapes: SymbolShape[];
  pins: SymbolPin[];
}

const AND: SymbolDef = {
  id: 'and',
  width: 40,
  height: 40,
  shapes: [{ kind: 'path', d: 'M0,0 H20 A20,20 0 0 1 20,40 H0 Z' }],
  pins: [
    { name: 'A', x: 0, y: 10, side: 'west' },
    { name: 'B', x: 0, y: 30, side: 'west' },
    { name: 'Y', x: 40, y: 20, side: 'east' },
  ],
};

const OR: SymbolDef = {
  id: 'or',
  width: 40,
  height: 40,
  shapes: [{ kind: 'path', d: 'M0,0 Q14,20 0,40 Q24,40 40,20 Q24,0 0,0 Z' }],
  pins: [
    { name: 'A', x: 0, y: 10, side: 'west' },
    { name: 'B', x: 0, y: 30, side: 'west' },
    { name: 'Y', x: 40, y: 20, side: 'east' },
  ],
};

const XOR: SymbolDef = {
  id: 'xor',
  width: 40,
  height: 40,
  shapes: [
    { kind: 'path', d: 'M0,0 Q14,20 0,40', fill: 'none' },
    { kind: 'path', d: 'M5,0 Q19,20 5,40 Q26,40 40,20 Q26,0 5,0 Z' },
  ],
  pins: [
    { name: 'A', x: 0, y: 10, side: 'west' },
    { name: 'B', x: 0, y: 30, side: 'west' },
    { name: 'Y', x: 40, y: 20, side: 'east' },
  ],
};

const NOT: SymbolDef = {
  id: 'not',
  width: 30,
  height: 20,
  shapes: [
    { kind: 'path', d: 'M0,0 L22,10 L0,20 Z' },
    { kind: 'circle', cx: 25, cy: 10, r: 3, fill: '#fff' },
  ],
  pins: [
    { name: 'A', x: 0, y: 10, side: 'west' },
    { name: 'Y', x: 30, y: 10, side: 'east' },
  ],
};

const MUX: SymbolDef = {
  id: 'mux',
  width: 30,
  height: 40,
  shapes: [
    { kind: 'path', d: 'M0,0 L30,10 L30,30 L0,40 Z' },
    { kind: 'text', x: 5, y: 12, text: '0', fontSize: 8 },
    { kind: 'text', x: 5, y: 32, text: '1', fontSize: 8 },
  ],
  pins: [
    { name: 'A', x: 0, y: 10, side: 'west' },
    { name: 'B', x: 0, y: 30, side: 'west' },
    { name: 'S', x: 20, y: 33, side: 'south' },
    { name: 'Y', x: 30, y: 20, side: 'east' },
  ],
};

const DFF: SymbolDef = {
  id: 'dff',
  width: 50,
  height: 50,
  shapes: [
    { kind: 'path', d: 'M0,0 H50 V50 H0 Z' },
    { kind: 'path', d: 'M0,35 L8,40 L0,45', fill: 'none' },
    { kind: 'text', x: 6, y: 13, text: 'D', fontSize: 9 },
    { kind: 'text', x: 44, y: 13, text: 'Q', fontSize: 9, anchor: 'end' },
  ],
  pins: [
    { name: 'D', x: 0, y: 10, side: 'west' },
    { name: 'CLK', x: 0, y: 40, side: 'west' },
    { name: 'Q', x: 50, y: 10, side: 'east' },
  ],
};

export const BUILTIN_SYMBOLS: SymbolDef[] = [AND, OR, XOR, NOT, MUX, DFF];

/** セル種別 → シンボル ID の標準割付 */
export const BUILTIN_TYPE_MAP: Record<string, string> = {
  $and: 'and',
  $logic_and: 'and',
  $or: 'or',
  $logic_or: 'or',
  $xor: 'xor',
  $not: 'not',
  $logic_not: 'not',
  $mux: 'mux',
  $dff: 'dff',
};

/** ユーザー定義シンボルライブラリファイルの中身 */
export interface SymbolLibraryFile {
  symbols?: SymbolDef[];
  /** セル種別 → シンボル ID の割付(組み込み分を上書き) */
  typeMap?: Record<string, string>;
}

/** シンボル引き当てに必要な情報一式(組み込み + ユーザー定義 + セル個別指定) */
export interface SymbolContext {
  symbols: Map<string, SymbolDef>;
  typeMap: Record<string, string>;
  /** セルのスタイルキー → シンボル ID。'none' は明示的な箱フォールバック */
  overrides?: Record<string, string>;
}

export const createSymbolContext = (
  userLibrary?: SymbolLibraryFile,
  overrides?: Record<string, string>,
): SymbolContext => {
  const symbols = new Map(BUILTIN_SYMBOLS.map((s) => [s.id, s]));
  for (const s of userLibrary?.symbols ?? []) symbols.set(s.id, s);
  return {
    symbols,
    typeMap: { ...BUILTIN_TYPE_MAP, ...userLibrary?.typeMap },
    overrides,
  };
};

/** シンボルのピン名集合がポート名集合と過不足なく一致するか */
export const pinsMatch = (def: SymbolDef, portNames: string[]): boolean => {
  const pinNames = new Set(def.pins.map((p) => p.name));
  return portNames.length === pinNames.size && portNames.every((name) => pinNames.has(name));
};

/**
 * セルへのシンボル引き当て。優先順: セル個別指定 → 種別割付。
 * 'none' 指定、未知 ID、ピン不一致は null(箱フォールバック)。
 */
export const resolveSymbolFor = (
  ctx: SymbolContext,
  cellKey: string,
  cellType: string,
  portNames: string[],
): SymbolDef | null => {
  const id = ctx.overrides?.[cellKey] ?? ctx.typeMap[cellType];
  if (!id || id === 'none') return null;
  const def = ctx.symbols.get(id);
  if (!def) return null;
  return pinsMatch(def, portNames) ? def : null;
};

/** シンボル定義 1 件を検証する(不正なら例外) */
export const validateSymbolDef = (s: SymbolDef): void => {
  if (typeof s.id !== 'string' || !s.id || s.id === 'none') {
    throw new Error('symbol without valid id');
  }
  if (typeof s.width !== 'number' || typeof s.height !== 'number') {
    throw new Error(`symbol ${s.id}: width/height required`);
  }
  if (!Array.isArray(s.shapes) || !Array.isArray(s.pins)) {
    throw new Error(`symbol ${s.id}: shapes/pins required`);
  }
  for (const p of s.pins) {
    if (typeof p.name !== 'string' || typeof p.x !== 'number' || typeof p.y !== 'number') {
      throw new Error(`symbol ${s.id}: invalid pin`);
    }
  }
};

/** シンボルライブラリ JSON をパース・検証する */
export const parseSymbolLibrary = (content: string): SymbolLibraryFile => {
  const json = JSON.parse(content) as SymbolLibraryFile;
  if (!Array.isArray(json.symbols) && typeof json.typeMap !== 'object') {
    throw new Error('not a symbol library (expected {symbols: [...], typeMap: {...}})');
  }
  for (const s of json.symbols ?? []) validateSymbolDef(s);
  return json;
};

export interface CellSymbol {
  /** 箱の中央に表示するラベル */
  label: string;
  /** 型名をそのまま表示するか(下位モジュール等) */
  showTypeName: boolean;
}

/** 箱フォールバック用の IEC 風ラベル */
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
  // パラメータ付きモジュール($paramod\alu\WIDTH=... / $paramod$<hash>\alu)は
  // 基底モジュール名だけを表示する(パラメータ列は長大で箱が巨大化するため)
  const paramod = /^\$paramod(?:\$[^\\]+)?\\([^\\]+)/.exec(cellType);
  if (paramod) return { label: paramod[1], showTypeName: true };
  // 未知のプリミティブ($ 始まり)は型名をラベルに、下位モジュールも型名表示
  return { label: cellType.replace(/^\$/, ''), showTypeName: true };
};
