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

// ファイル名はスクリプトへ埋め込まず固定名を使う(名前起因の script 破壊を防ぐ)
const IN_FILE = 'design.sv';
const OUT_FILE = 'out.json';
const SCRIPT = `read_verilog -sv ${IN_FILE}; hierarchy -auto-top; proc; opt_clean; write_json ${OUT_FILE}`;

export const yosysWasmGenerator: NetlistGenerator = {
  id: 'yosys-wasm',
  displayName: 'Yosys (WebAssembly)',
  fileExtensions: ['v', 'sv'],

  canGenerate({ fileName }: GenerateInput): boolean {
    return /\.(v|sv)$/i.test(fileName);
  },

  async generate({ fileName, content }: GenerateInput): Promise<GenerateResult> {
    const { runYosys } = await import('@yowasp/yosys');
    const logs: string[] = [];
    const decoder = new TextDecoder();
    const collect = (bytes: Uint8Array | null) => {
      if (bytes) logs.push(decoder.decode(bytes));
    };
    let out: Record<string, unknown>;
    try {
      out = (await runYosys(['-p', SCRIPT], { [IN_FILE]: content }, {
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
    const json = out?.[OUT_FILE];
    if (typeof json !== 'string') {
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
