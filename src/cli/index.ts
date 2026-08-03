/**
 * CLI 開発用エントリ: `bun src/cli/index.ts <入力> ...`
 * HDL 入力は node_modules の @yowasp/yosys を使う(要 bun install 済み環境)。
 * 単一バイナリ配布用は packed.mjs(yowasp 資産を同梱)を使うこと。
 */
import './runtimeShim';
import { runCli } from './main';

runCli(process.argv.slice(2)).catch((e: Error) => {
  process.stderr.write(`エラー: ${e.message}\n`);
  process.exit(1);
});
