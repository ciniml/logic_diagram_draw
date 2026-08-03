/**
 * CLI スモークテスト(Bun で実行): bun e2e/cli.test.mjs
 *
 * runCli を直接呼び、JSON 入力・スタイル適用(改名追従込み)・HDL 入力を確認する。
 * HDL は Yosys WASM(node_modules 同梱)を使うため初回は数十秒かかることがある。
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
await import(join(ROOT, 'src/cli/runtimeShim.ts'));
const { runCli } = await import(join(ROOT, 'src/cli/main.ts'));

const tmp = mkdtempSync(join(tmpdir(), 'diagram-cli-e2e-'));
const assert = (cond, message) => {
  if (!cond) throw new Error(`assertion failed: ${message}`);
};
const test = async (name, fn) => {
  await fn();
  console.log(`ok - ${name}`);
};

try {
  await test('JSON 入力 → SVG', async () => {
    const out = join(tmp, 'counter.svg');
    await runCli([join(ROOT, 'samples/counter.json'), '-o', out]);
    const svg = readFileSync(out, 'utf8');
    assert(svg.startsWith('<svg'), 'SVG で始まらない');
    assert(svg.includes('count'), 'ポート名が含まれない');
  });

  await test('スタイル適用 + セル改名追従(v1 スタイル → v2 ネットリスト)', async () => {
    const out = join(tmp, 'counter_v2.svg');
    await runCli([
      join(ROOT, 'samples/counter_v2.json'),
      '-s',
      join(ROOT, 'e2e/fixtures/style-counter-v1.json'),
      '-o',
      out,
    ]);
    const svg = readFileSync(out, 'utf8');
    assert(svg.includes('#cc0000'), 'ネット色が適用されない(改名追従の失敗)');
    // 手動経路のウェイポイント (x,185) を通る折れ線が生きていること
    assert(/ 185 L /.test(svg), '手動経路が適用されない(改名追従の失敗)');
  });

  await test('PNG 出力(resvg-wasm + 同梱フォント)', async () => {
    const out = join(tmp, 'counter.png');
    await runCli([join(ROOT, 'samples/counter.json'), '-o', out]);
    const buf = readFileSync(out);
    assert(
      buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50,
      'PNG マジックナンバーで始まらない',
    );
  });

  await test('HDL 入力(Yosys WASM)→ SVG', async () => {
    const out = join(tmp, 'hdl.svg');
    await runCli([join(ROOT, 'samples/counter.sv'), '-o', out]);
    const svg = readFileSync(out, 'utf8');
    assert(svg.startsWith('<svg'), 'SVG で始まらない');
  });

  console.log('CLI スモーク: 全テスト成功');
} catch (e) {
  console.error(`失敗:\n${e.stack}`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
