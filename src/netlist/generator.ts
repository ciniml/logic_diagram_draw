/**
 * ネットリスト生成(HDL → ネットリストファイル)の抽象レイヤ。
 *
 * インポータ(importer.ts)と対になる構成で、生成器は中立モデルを直接作らず、
 * 必ず「何らかのネットリスト形式のファイル内容」を返す。その内容を既存の
 * ImporterRegistry へ渡すことで、形式が単一の真実であり続けるようにする。
 * Yosys(WASM)以外のツールへ差し替える場合はこのインターフェイスを実装する。
 */

export interface GenerateInput {
  fileName: string;
  content: string;
  /** 複数ファイルからなるデザインの残りのファイル(fileName/content と同形式) */
  extraFiles?: { fileName: string; content: string }[];
}

export interface GenerateResult {
  /** 生成されたネットリストファイルの内容 */
  content: string;
  /** 生成物のファイル名(インポータの自動判別ヒント) */
  fileName: string;
  /** 使うべきインポータが確定している場合の ID */
  importerId?: string;
  /** 生成ツールのログ(警告表示などに使える) */
  log?: string;
}

export class NetlistGenerateError extends Error {
  readonly generatorId?: string;
  readonly log?: string;

  constructor(message: string, generatorId?: string, log?: string) {
    super(message);
    this.name = 'NetlistGenerateError';
    this.generatorId = generatorId;
    this.log = log;
  }
}

export interface NetlistGenerator {
  /** 一意な ID */
  readonly id: string;
  /** UI 表示名 */
  readonly displayName: string;
  /** 対応拡張子(先頭ドットなし、小文字) */
  readonly fileExtensions: string[];
  canGenerate(input: GenerateInput): boolean;
  /** HDL からネットリストファイルを生成する。失敗時は NetlistGenerateError */
  generate(input: GenerateInput): Promise<GenerateResult>;
}

export class GeneratorRegistry {
  private generators: NetlistGenerator[] = [];

  register(generator: NetlistGenerator): void {
    if (this.generators.some((g) => g.id === generator.id)) {
      throw new Error(`generator already registered: ${generator.id}`);
    }
    this.generators.push(generator);
  }

  all(): readonly NetlistGenerator[] {
    return this.generators;
  }

  /** 対応拡張子の集合(ファイル選択ダイアログ用) */
  acceptExtensions(): string[] {
    return [...new Set(this.generators.flatMap((g) => g.fileExtensions))];
  }

  findFor(input: GenerateInput): NetlistGenerator | undefined {
    return this.generators.find((g) => g.canGenerate(input));
  }

  async generate(input: GenerateInput): Promise<GenerateResult> {
    const generator = this.findFor(input);
    if (!generator) {
      throw new NetlistGenerateError(`no generator can handle this file: ${input.fileName}`);
    }
    return generator.generate(input);
  }
}
