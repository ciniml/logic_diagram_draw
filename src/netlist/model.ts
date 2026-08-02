/**
 * ツール内部の中立ネットリストモデル。
 *
 * 特定のツール(Yosys など)の出力形式には依存しない。外部形式からの変換は
 * importer.ts の NetlistImporter 実装が担い、アプリ本体(レイアウト・描画・
 * スタイル管理)はこのモデルだけを参照する。
 */

export type PortDirection = 'input' | 'output' | 'inout' | 'unknown';

/**
 * 1 ビット分の信号の識別子。
 * - number: モジュール内で一意な信号 ID
 * - string: 定数ビット ('0' | '1' | 'x' | 'z')
 */
export type BitId = number | string;

export const isConstantBit = (bit: BitId): bit is string => typeof bit === 'string';

/** モジュール境界のポート */
export interface ModulePort {
  name: string;
  direction: PortDirection;
  /** LSB first */
  bits: BitId[];
}

/** セル(インスタンス)の 1 ポートと、その接続先ビット */
export interface CellPort {
  name: string;
  direction: PortDirection;
  /** LSB first */
  bits: BitId[];
}

/** セル = プリミティブまたは下位モジュールのインスタンス */
export interface Cell {
  /** インスタンス名(モジュール内で一意) */
  name: string;
  /** セル種別。プリミティブ ID または下位モジュール名 */
  type: string;
  ports: CellPort[];
  parameters?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
}

/** 信号ビット列に付いた名前(デバッグ・表示用) */
export interface NetName {
  name: string;
  bits: BitId[];
}

export interface Module {
  name: string;
  ports: ModulePort[];
  cells: Cell[];
  netNames: NetName[];
  attributes?: Record<string, unknown>;
}

export interface Netlist {
  /** デザイン名(なければ topModule 名など) */
  name?: string;
  /** トップモジュール名(判別できた場合) */
  topModule?: string;
  modules: Record<string, Module>;
  /** どのインポータで取り込んだかのトレース情報 */
  source?: {
    importerId: string;
    fileName?: string;
  };
}
