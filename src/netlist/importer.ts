/**
 * ネットリストインポートの抽象レイヤ。
 *
 * 新しい形式(例: Verilog 構造記述、EDIF、独自 JSON)に対応する場合は
 * NetlistImporter を実装して registry に登録するだけでよく、
 * アプリ本体のコードは変更不要にする。
 */

import type { Netlist } from './model';
import { inferUnknownPortDirections } from './connectivity';

export interface ImportInput {
  /** 判別のヒントに使うファイル名(任意) */
  fileName?: string;
  /** ファイル内容(テキスト) */
  content: string;
}

export class NetlistImportError extends Error {
  readonly importerId?: string;

  constructor(message: string, importerId?: string) {
    super(message);
    this.name = 'NetlistImportError';
    this.importerId = importerId;
  }
}

export interface NetlistImporter {
  /** 一意な ID(スタイルファイル等への記録にも使う) */
  readonly id: string;
  /** UI 表示名 */
  readonly displayName: string;
  /** 対応拡張子(先頭ドットなし、小文字) */
  readonly fileExtensions: string[];
  /**
   * この入力を取り込めそうかの軽量判定。
   * ファイル名の拡張子や内容の先頭を見る程度にとどめ、完全なパースはしない。
   */
  canImport(input: ImportInput): boolean;
  /** 入力を中立モデルへ変換する。失敗時は NetlistImportError を投げる。 */
  import(input: ImportInput): Netlist | Promise<Netlist>;
}

export class ImporterRegistry {
  private importers: NetlistImporter[] = [];

  register(importer: NetlistImporter): void {
    if (this.importers.some((i) => i.id === importer.id)) {
      throw new Error(`importer already registered: ${importer.id}`);
    }
    this.importers.push(importer);
  }

  all(): readonly NetlistImporter[] {
    return this.importers;
  }

  byId(id: string): NetlistImporter | undefined {
    return this.importers.find((i) => i.id === id);
  }

  /** 入力に対応できるインポータを探す(登録順に canImport で判定) */
  findFor(input: ImportInput): NetlistImporter | undefined {
    return this.importers.find((i) => i.canImport(input));
  }

  /**
   * 入力を取り込む。importerId 指定があればそれを、なければ自動判別する。
   */
  async import(input: ImportInput, importerId?: string): Promise<Netlist> {
    const importer = importerId ? this.byId(importerId) : this.findFor(input);
    if (!importer) {
      throw new NetlistImportError(
        importerId
          ? `unknown importer: ${importerId}`
          : `no importer can handle this file${input.fileName ? `: ${input.fileName}` : ''}`,
      );
    }
    const netlist = await importer.import(input);
    // 定義の無いモジュール(ブラックボックス)のポート向きを接続から推定する
    for (const module of Object.values(netlist.modules)) {
      inferUnknownPortDirections(module);
    }
    return {
      ...netlist,
      source: { importerId: importer.id, fileName: input.fileName },
    };
  }
}
