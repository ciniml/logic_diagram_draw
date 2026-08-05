/**
 * YoWASP(Yosys の WebAssembly ビルド)によるブラウザ内ネットリスト生成。
 * 出力は Yosys JSON で、既存の yosys-json インポータへ渡す。
 *
 * 本体(約 40MB の WASM)は初回実行時に動的 import で遅延ロードする。
 */

import {
  NetlistGenerateError,
  type GenerateInput,
  type GenerateResult,
  type NetlistGenerator,
} from '../generator';

// ファイル名はスクリプトへ埋め込まず連番の固定名を使う(名前起因の script 破壊を防ぐ)
const OUT_FILE = 'out.json';
const inFileName = (i: number) => `design_${i}.sv`;

/**
 * SystemVerilog フロントエンドは 3 段構え:
 * 1. read_slang(yosys-slang): モダン SV(Veryl 生成コード等)に強く、
 *    --ignore-unknown-modules で未定義モジュールをブラックボックス化できる。
 *    ただしパラメータ付きの未定義モジュールは非対応(ハードエラー)。
 * 2. read_verilog -sv: SV 対応は限定的だが、パラメータ付きの未定義
 *    モジュールも許容する(従来動作)。
 * 3. 混成(複数ファイル時の最終手段): 各ファイルを read_verilog で試し読みして
 *    パースできないもの(Veryl 生成コード等)だけ read_slang へ回し、
 *    同一デザインに両フロントエンドで読み込む。slang がデザイン全体を
 *    エラボレーションする際の WASM クラッシュ(上流バグ)の回避にもなる。
 */
const FRONTENDS = [
  { id: 'slang', read: (names: string[]) => `read_slang --ignore-unknown-modules ${names.join(' ')}` },
  { id: 'verilog', read: (names: string[]) => `read_verilog -sv ${names.join(' ')}` },
];

/** 端末色エスケープの除去(slang の診断はエラー表示用に色付きで出る) */
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');

/**
 * エラー行(design_N.sv:行:桁)から該当ソース行の先頭識別子を取り、
 * 定義が見つからないモジュール名の一覧を推定する。
 */
const findMissingModules = (log: string, contents: string[]): string[] => {
  const found = new Set<string>();
  const re = /design_(\d+)\.sv:(\d+):\d+: error: parameters on unknown blackboxes unsupported/g;
  for (const m of log.matchAll(re)) {
    const lines = contents[Number(m[1])]?.split('\n');
    const line = lines?.[Number(m[2]) - 1] ?? '';
    const ident = /^\s*([A-Za-z_][\w$]*)/.exec(line);
    if (ident) found.add(ident[1]);
  }
  return [...found];
};

/** 既知の失敗パターンへの日本語ヒント */
const errorHint = (log: string, contents: string[]): string => {
  if (/parameters on unknown blackboxes unsupported/.test(log)) {
    const missing = findMissingModules(log, contents);
    const who = missing.length > 0 ? `(対象: ${missing.join(', ')})` : '';
    return (
      `ヒント: 定義が見つからないモジュールをパラメータ付きでインスタンス化しています${who}。` +
      'そのモジュールの定義(またはポート宣言だけのスタブ)のファイルも一緒に読み込んでください。\n'
    );
  }
  if (/implicit port connections but the module it instantiates is unknown/.test(log)) {
    return (
      'ヒント: `.*`(暗黙のポート接続)は相手モジュールの定義が無いと展開できません。' +
      '定義ファイルも一緒に読み込んでください。\n'
    );
  }
  return '';
};

type YowaspYosys = typeof import('@yowasp/yosys');

/**
 * @yowasp/yosys のロード方法の差し替え口。単一バイナリ CLI では wasm 資産を
 * キャッシュへ展開した先の bundle.js を import するため、エントリ側で上書きする。
 */
const loadYosys = (): Promise<YowaspYosys> => {
  const hook = (globalThis as { __loadYowaspYosys?: () => Promise<YowaspYosys> })
    .__loadYowaspYosys;
  return hook ? hook() : import('@yowasp/yosys');
};

export const yosysWasmGenerator: NetlistGenerator = {
  id: 'yosys-wasm',
  displayName: 'Yosys (WebAssembly)',
  fileExtensions: ['v', 'sv'],

  canGenerate({ fileName }: GenerateInput): boolean {
    return /\.(v|sv)$/i.test(fileName);
  },

  async generate({ fileName, content, extraFiles }: GenerateInput): Promise<GenerateResult> {
    const { runYosys } = await loadYosys();
    const decoder = new TextDecoder();
    // 複数ファイルはまとめて読み、hierarchy -auto-top にトップを推定させる
    const contents = [content, ...(extraFiles ?? []).map((f) => f.content)];
    const originalNames = [fileName, ...(extraFiles ?? []).map((f) => f.fileName)];
    const names = contents.map((_, i) => inFileName(i));
    const files = Object.fromEntries(contents.map((c, i) => [inFileName(i), c]));
    /** 表示用: 連番の内部ファイル名を元のファイル名へ戻す */
    const toOriginalNames = (s: string): string =>
      s.replace(/design_(\d+)\.sv/g, (all, i) => originalNames[Number(i)] ?? all);

    const failures: string[] = [];
    /** 読み込みコマンド + 共通後段を 1 回実行。失敗は failures へ積んで null */
    const runScript = async (id: string, readCmd: string): Promise<GenerateResult | null> => {
      const logs: string[] = [];
      const collect = (bytes: Uint8Array | null) => {
        if (bytes) logs.push(decoder.decode(bytes));
      };
      const script = `${readCmd}; hierarchy -auto-top; proc; opt_clean; write_json ${OUT_FILE}`;
      let out: Record<string, unknown> | null = null;
      try {
        out = (await runYosys(['-p', script], files, {
          stdout: collect,
          stderr: collect,
        })) as Record<string, unknown>;
      } catch (e) {
        const log = stripAnsi(logs.join(''));
        const errorLines = log
          .split('\n')
          .filter((l) => /error/i.test(l))
          .slice(0, 6)
          .join('\n');
        failures.push(`[${id}] ${(e as Error).message ?? String(e)}\n${errorLines}`);
        return null;
      }
      // 実行環境により文字列/バイト列のどちらでも返り得る
      const raw = out?.[OUT_FILE];
      const json =
        typeof raw === 'string' ? raw : raw instanceof Uint8Array ? decoder.decode(raw) : null;
      if (json === null) {
        failures.push(`[${id}] Yosys produced no output`);
        return null;
      }
      return {
        content: json,
        fileName: fileName.replace(/\.[^.]+$/, '') + '.json',
        importerId: 'yosys-json',
        log: logs.join('\n'),
      };
    };

    for (const frontend of FRONTENDS) {
      const result = await runScript(frontend.id, frontend.read(names));
      if (result) return result;
    }

    // 第 3 戦略: フロントエンド混成。各ファイルを read_verilog で試し読みして
    // パースできないもの(Veryl 生成コード等)だけ read_slang へ回す。
    // slang が読んだモジュールに付く top 属性は消してから auto-top で選定する。
    if (contents.length > 1) {
      const verilogNames: string[] = [];
      const slangNames: string[] = [];
      for (const [i, name] of names.entries()) {
        try {
          await runYosys(['-p', `read_verilog -sv ${name}`], { [name]: contents[i] }, {});
          verilogNames.push(name);
        } catch {
          slangNames.push(name);
        }
      }
      if (verilogNames.length > 0 && slangNames.length > 0) {
        const result = await runScript(
          'mixed',
          `read_slang ${slangNames.join(' ')}; ` +
            `read_verilog -sv ${verilogNames.join(' ')}; ` +
            'setattr -mod -unset top',
        );
        if (result) return result;
      }
    }
    // ヒント抽出は内部ファイル名(design_N.sv)のまま行い、表示は元の名前へ戻す
    const combined = failures.join('\n');
    const display = toOriginalNames(combined);
    throw new NetlistGenerateError(
      `Yosys failed:\n${errorHint(combined, contents)}${display}`,
      'yosys-wasm',
      display,
    );
  },
};
