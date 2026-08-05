/**
 * CLI スモークテスト(Bun で実行): bun e2e/cli.test.mjs
 *
 * runCli を直接呼び、JSON 入力・スタイル適用(改名追従込み)・HDL 入力を確認する。
 * HDL は Yosys WASM(node_modules 同梱)を使うため初回は数十秒かかることがある。
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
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

  await test('複数ファイル HDL + 合成結果の書き出し(--emit-netlist)', async () => {
    const out = join(tmp, 'alu.svg');
    const emitted = join(tmp, 'alu.json');
    await runCli([
      join(ROOT, 'samples/alu_top.sv'),
      join(ROOT, 'samples/alu.sv'),
      '--emit-netlist',
      emitted,
      '-o',
      out,
    ]);
    const netlist = JSON.parse(readFileSync(emitted, 'utf8'));
    assert('alu_top' in netlist.modules, '合成結果に alu_top がない');
    assert(readFileSync(out, 'utf8').startsWith('<svg'), 'SVG で始まらない');
    // 書き出したネットリストは再入力できる
    const out2 = join(tmp, 'alu_reload.svg');
    await runCli([emitted, '-o', out2]);
    assert(readFileSync(out2, 'utf8').startsWith('<svg'), '再読込の SVG で始まらない');
  });

  await test('未定義モジュールのブラックボックス扱い(方向推定)', async () => {
    // alu.sv を渡さず alu_top.sv だけ合成 → alu はポート接続から向きを推定
    const out = join(tmp, 'bbox.svg');
    const emitted = join(tmp, 'bbox.json');
    await runCli([join(ROOT, 'samples/alu_top.sv'), '--emit-netlist', emitted, '-o', out]);
    const { createDefaultRegistry } = await import(join(ROOT, 'src/netlist/registry.ts'));
    const { extractEdges } = await import(join(ROOT, 'src/netlist/connectivity.ts'));
    const netlist = await createDefaultRegistry().import({
      fileName: 'bbox.json',
      content: readFileSync(emitted, 'utf8'),
    });
    const top = netlist.modules['alu_top'];
    const alu = top.cells.find((c) => c.type === 'alu');
    assert(alu, 'alu セルが見つからない');
    const dirs = Object.fromEntries(alu.ports.map((p) => [p.name, p.direction]));
    assert(dirs.y === 'output', `y が出力に推定されない: ${JSON.stringify(dirs)}`);
    assert(
      dirs.a === 'input' && dirs.b === 'input' && dirs.op === 'input',
      `入力の推定が想定外: ${JSON.stringify(dirs)}`,
    );
    // 出力昇格により y → DFF のエッジが存在する
    const fromAlu = extractEdges(top).filter((e) => e.from.cell === alu.name);
    assert(fromAlu.length > 0, 'ブラックボックス出力からのエッジがない');
  });

  await test('zip 入力(複数 HDL を 1 ファイルにまとめて)', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const zipPath = join(tmp, 'design.zip');
    writeFileSync(
      zipPath,
      zipSync({
        'alu_top.sv': strToU8(readFileSync(join(ROOT, 'samples/alu_top.sv'), 'utf8')),
        'src/alu.sv': strToU8(readFileSync(join(ROOT, 'samples/alu.sv'), 'utf8')),
      }),
    );
    const out = join(tmp, 'zip.svg');
    await runCli([zipPath, '-o', out]);
    assert(readFileSync(out, 'utf8').startsWith('<svg'), 'SVG で始まらない');
  });

  console.log('CLI スモーク: 全テスト成功');
} catch (e) {
  console.error(`失敗:\n${e.stack}`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
