/**
 * SVG → PNG ラスタライズ(resvg-wasm)。
 * 実行環境に依存しない中核。wasm とフォントの入手方法は環境ごとに異なるため、
 * 先に initRasterizer で注入する(ブラウザ: rasterizeBrowser.ts、
 * CLI: src/cli/resvgAssets.mjs 経由)。
 *
 * resvg はシステムフォントへアクセスできないため、テキスト描画には
 * フォントバッファの注入が必須(同梱の Noto Sans JP を使う)。
 */

import { initWasm, Resvg, type InitInput } from '@resvg/resvg-wasm';

let ready: Promise<void> | null = null;
let fontBuffers: Uint8Array[] = [];

/** wasm 本体とフォントを与えて初期化する(2 回目以降の呼び出しは無視) */
export const initRasterizer = (
  wasm: InitInput | Promise<InitInput>,
  fonts: Uint8Array[],
): Promise<void> => {
  if (!ready) {
    fontBuffers = fonts;
    ready = initWasm(wasm);
  }
  return ready;
};

export const svgToPngBytes = async (svg: string, scale = 2): Promise<Uint8Array> => {
  if (!ready) throw new Error('initRasterizer が呼ばれていません');
  await ready;
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: scale },
    font: {
      fontBuffers,
      // SVG の font-family(system-ui 等)は wasm 内で解決できないため、
      // 総称・既定とも同梱フォントへ寄せる
      defaultFontFamily: 'Noto Sans JP',
      sansSerifFamily: 'Noto Sans JP',
    },
  });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
};
