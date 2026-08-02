/**
 * SVG / PNG エクスポート。
 * 画面表示と同じ DiagramContents をスタンドアロン SVG として直列化する。
 * PNG は当面 canvas でラスタライズ(将来 resvg-wasm へ置換予定)。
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

export const diagramToPngBlob = (
  diagram: LaidOutDiagram,
  styles?: DiagramStyles,
  scale = 2,
): Promise<Blob> => {
  const svg = diagramToSvgString(diagram, styles);
  const w = Math.ceil(diagram.width + PAD * 2);
  const h = Math.ceil(diagram.height + PAD * 2);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('canvas 2d context unavailable'));
        return;
      }
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))),
        'image/png',
      );
    };
    img.onerror = () => reject(new Error('SVG rasterization failed'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
};

export const downloadBlob = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
};
