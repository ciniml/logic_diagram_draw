/**
 * ブラウザ用のラスタライザ初期化。wasm とフォントは Vite のアセット URL
 * (new URL + import.meta.url)から取得する(PNG エクスポート時に遅延ロード)。
 */

import { initRasterizer } from './rasterize';

const wasmUrl = new URL(
  '../../node_modules/@resvg/resvg-wasm/index_bg.wasm',
  import.meta.url,
);
const fontUrl = new URL('../../assets/fonts/NotoSansJP.ttf', import.meta.url);

let initialized: Promise<void> | null = null;

export const ensureBrowserRasterizer = (): Promise<void> => {
  initialized ??= (async () => {
    const font = new Uint8Array(await (await fetch(fontUrl)).arrayBuffer());
    await initRasterizer(fetch(wasmUrl), [font]);
  })();
  return initialized;
};
