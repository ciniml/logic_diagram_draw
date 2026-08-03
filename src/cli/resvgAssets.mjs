/**
 * CLI 用: resvg の wasm と同梱フォントを読み込む(Bun 専用)。
 * `with { type: 'file' }` により、`bun build --compile` の単一バイナリでは
 * 資産が埋め込まれ、通常実行ではファイルパスがそのまま返る。
 * (この import 属性は Node では動かないため、PNG 出力は Bun 専用)
 */
import wasmPath from '../../node_modules/@resvg/resvg-wasm/index_bg.wasm' with { type: 'file' };
import fontPath from '../../assets/fonts/NotoSansJP.ttf' with { type: 'file' };
import { readFileSync } from 'node:fs';

export const loadResvgAssets = () => ({
  wasm: readFileSync(wasmPath),
  fonts: [new Uint8Array(readFileSync(fontPath))],
});
