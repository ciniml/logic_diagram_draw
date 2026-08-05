/**
 * zip アーカイブからの HDL ファイル取り出し。
 * 複数ファイルのデザインを 1 つの zip でまとめて読み込めるようにする
 * (ブラウザの「HDL を開く」と CLI 入力の両方から使う)。
 */

import { unzipSync } from 'fflate';

export const isZipFileName = (name: string): boolean => /\.zip$/i.test(name);

/** zip バイト列から .v / .sv エントリを取り出す(ディレクトリ階層は無視) */
export const extractHdlFromZip = (
  bytes: Uint8Array,
): { fileName: string; content: string }[] => {
  const entries = unzipSync(bytes);
  const decoder = new TextDecoder();
  const out: { fileName: string; content: string }[] = [];
  for (const [path, data] of Object.entries(entries)) {
    if (path.endsWith('/')) continue;
    const base = path.split('/').pop() ?? path;
    // macOS のメタデータや隠しファイルは無視
    if (path.startsWith('__MACOSX/') || base.startsWith('.')) continue;
    if (!/\.(v|sv)$/i.test(base)) continue;
    out.push({ fileName: base, content: decoder.decode(data) });
  }
  if (out.length === 0) {
    throw new Error('zip 内に HDL ファイル(.v / .sv)が見つかりません');
  }
  return out;
};
