/**
 * SVG / PNG エクスポート。
 * 画面表示と同じ DiagramContents をスタンドアロン SVG として直列化する。
 * PNG は resvg-wasm でラスタライズ(同梱フォントで環境非依存の出力)。
 */

import { renderToStaticMarkup } from 'react-dom/server';
import type { LaidOutDiagram } from '../layout/layout';
import { DiagramContents, type DiagramStyles } from '../components/SchematicView';

const PAD = 10;

export const diagramToSvgString = (diagram: LaidOutDiagram, styles?: DiagramStyles): string => {
  const w = Math.ceil(diagram.width + PAD * 2);
  const h = Math.ceil(diagram.height + PAD * 2);
  const body = renderToStaticMarkup(
    <g transform={`translate(${PAD}, ${PAD})`}>
      <DiagramContents diagram={diagram} styles={styles} />
    </g>,
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" ` +
    `viewBox="0 0 ${w} ${h}" font-family="system-ui, sans-serif">` +
    `<rect width="${w}" height="${h}" fill="#ffffff"/>` +
    body +
    `</svg>`
  );
};

export const diagramToPngBlob = async (
  diagram: LaidOutDiagram,
  styles?: DiagramStyles,
  scale = 2,
): Promise<Blob> => {
  const svg = diagramToSvgString(diagram, styles);
  // resvg-wasm + フォントは PNG エクスポート時に遅延ロードする
  const [{ ensureBrowserRasterizer }, { svgToPngBytes }] = await Promise.all([
    import('./rasterizeBrowser'),
    import('./rasterize'),
  ]);
  await ensureBrowserRasterizer();
  const bytes = await svgToPngBytes(svg, scale);
  return new Blob([bytes as BlobPart], { type: 'image/png' });
};

export const downloadBlob = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
};
