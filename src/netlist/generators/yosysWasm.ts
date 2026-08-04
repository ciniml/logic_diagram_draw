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
    const logs: string[] = [];
    const decoder = new TextDecoder();
    const collect = (bytes: Uint8Array | null) => {
      if (bytes) logs.push(decoder.decode(bytes));
    };
    // 複数ファイルはまとめて read_verilog し、hierarchy -auto-top にトップを推定させる
    const contents = [content, ...(extraFiles ?? []).map((f) => f.content)];
    const files = Object.fromEntries(contents.map((c, i) => [inFileName(i), c]));
    const script =
      `read_verilog -sv ${contents.map((_, i) => inFileName(i)).join(' ')}; ` +
      `hierarchy -auto-top; proc; opt_clean; write_json ${OUT_FILE}`;
    let out: Record<string, unknown>;
    try {
      out = (await runYosys(['-p', script], files, {
        stdout: collect,
        stderr: collect,
      })) as Record<string, unknown>;
    } catch (e) {
      throw new NetlistGenerateError(
        `Yosys failed: ${(e as Error).message}\n${logs.slice(-8).join('\n')}`,
        'yosys-wasm',
        logs.join('\n'),
      );
    }
    // 実行環境により文字列/バイト列のどちらでも返り得る
    const raw = out?.[OUT_FILE];
    const json =
      typeof raw === 'string' ? raw : raw instanceof Uint8Array ? decoder.decode(raw) : null;
    if (json === null) {
      throw new NetlistGenerateError('Yosys produced no output', 'yosys-wasm', logs.join('\n'));
    }
    return {
      content: json,
      fileName: fileName.replace(/\.[^.]+$/, '') + '.json',
      importerId: 'yosys-json',
      log: logs.join('\n'),
    };
  },
};
