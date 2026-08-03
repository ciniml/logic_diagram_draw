/**
 * 組み込みサンプルの一覧。実体は samples/*.json(ファイルとしても開ける)を
 * JSON import で共有する。
 */

import counter from '../../samples/counter.json';
import counterV2 from '../../samples/counter_v2.json';
import aluTop from '../../samples/alu_top.json';
import gates from '../../samples/gates.json';

export interface SampleEntry {
  id: string;
  label: string;
  json: unknown;
}

export const SAMPLES: SampleEntry[] = [
  { id: 'counter', label: 'カウンタ (counter)', json: counter },
  { id: 'alu_top', label: 'ALU (alu_top)', json: aluTop },
  { id: 'gates', label: 'ゲート一覧 (gates)', json: gates },
  { id: 'counter_v2', label: 'カウンタ再生成版 (counter_v2)', json: counterV2 },
];

/** サンプル ID からネットリスト文字列を得る(未知 ID は null) */
export const sampleContent = (id: string): { content: string; fileName: string } | null => {
  const sample = SAMPLES.find((s) => s.id === id);
  return sample
    ? { content: JSON.stringify(sample.json), fileName: `${sample.id}.json` }
    : null;
};
