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
 * SystemVerilog フロントエンドは 2 段構え:
 * 1. read_slang(yosys-slang): モダン SV(Veryl 生成コード等)に強く、
 *    --ignore-unknown-modules で未定義モジュールをブラックボックス化できる。
 *    ただしパラメータ付きの未定義モジュールは非対応(ハードエラー)。
 * 2. read_verilog -sv: SV 対応は限定的だが、パラメータ付きの未定義
 *    モジュールも許容する(従来動作)。
 */
const FRONTENDS = [
  { id: 'slang', read: (names: string[]) => `read_slang --ignore-unknown-modules ${names.join(' ')}` },
  { id: 'verilog', read: (names: string[]) => `read_verilog -sv ${names.join(' ')}` },
];

/** 既知の失敗パターンへの日本語ヒント */
const errorHint = (log: string): string => {
  if (/parameters on unknown blackboxes unsupported/.test(log)) {
    return (
      'ヒント: パラメータ付きで未定義モジュールをインスタンス化しています。' +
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
    const names = contents.map((_, i) => inFileName(i));
    const files = Object.fromEntries(contents.map((c, i) => [inFileName(i), c]));

    const failures: string[] = [];
    for (const frontend of FRONTENDS) {
      const logs: string[] = [];
      const collect = (bytes: Uint8Array | null) => {
        if (bytes) logs.push(decoder.decode(bytes));
      };
      const script =
        `${frontend.read(names)}; hierarchy -auto-top; proc; opt_clean; write_json ${OUT_FILE}`;
      let out: Record<string, unknown> | null = null;
      try {
        out = (await runYosys(['-p', script], files, {
          stdout: collect,
          stderr: collect,
        })) as Record<string, unknown>;
      } catch (e) {
        const log = logs.join('');
        const errorLines = log
          .split('\n')
          .filter((l) => /error/i.test(l))
          .slice(0, 6)
          .join('\n');
        failures.push(`[${frontend.id}] ${(e as Error).message}\n${errorLines}`);
        continue;
      }
      // 実行環境により文字列/バイト列のどちらでも返り得る
      const raw = out?.[OUT_FILE];
      const json =
        typeof raw === 'string' ? raw : raw instanceof Uint8Array ? decoder.decode(raw) : null;
      if (json === null) {
        failures.push(`[${frontend.id}] Yosys produced no output`);
        continue;
      }
      return {
        content: json,
        fileName: fileName.replace(/\.[^.]+$/, '') + '.json',
        importerId: 'yosys-json',
        log: logs.join('\n'),
      };
    }
    const combined = failures.join('\n');
    throw new NetlistGenerateError(
      `Yosys failed:\n${errorHint(combined)}${combined}`,
      'yosys-wasm',
      combined,
    );
  },
};
