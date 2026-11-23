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

  await test('自動配置・ドラッグ後再配線の品質(エッジがノード・ノード名を貫通しない、端点がピンに一致)', async () => {
    const { createDefaultRegistry } = await import(join(ROOT, 'src/netlist/registry.ts'));
    const { layoutModule } = await import(join(ROOT, 'src/layout/layout.ts'));
    // 軸平行な線分と矩形の内部(1px 内側)の交差判定
    const hits = (a, b, r) => {
      const x0 = r.x + 1, x1 = r.x + r.width - 1, y0 = r.y + 1, y1 = r.y + r.height - 1;
      if (Math.abs(a.y - b.y) < 0.5) {
        return a.y > y0 && a.y < y1 && Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1;
      }
      return a.x > x0 && a.x < x1 && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
    };
    const check = (name, d) => {
      const byKey = new Map(d.nodes.map((n) => [n.key, n]));
      for (const e of d.edges) {
        const pts = e.sections.flat();
        for (let i = 0; i + 1 < pts.length; i++) {
          const [a, b] = [pts[i], pts[i + 1]];
          assert(
            Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5,
            `${name}: 斜めの線分 ${e.id}`,
          );
          for (const n of d.nodes) {
            // シンボル内部のピン(MUX の S など)へ入る端の線分は自ノードを通ってよい
            const own = (i === 0 && n.key === e.from.nodeKey) ||
              (i === pts.length - 2 && n.key === e.to.nodeKey);
            if (!own) assert(!hits(a, b, n), `${name}: ${e.id} が ${n.key} を貫通`);
            if (n.kind === 'cell') {
              const label = { x: n.x, y: n.y - 13, width: n.name.length * 5.2, height: 11 };
              assert(!hits(a, b, label), `${name}: ${e.id} が ${n.key} のノード名を貫通`);
            }
          }
        }
        for (const [ref, pt] of [[e.from, pts[0]], [e.to, pts[pts.length - 1]]]) {
          const n = byKey.get(ref.nodeKey);
          const p = ref.port !== null && n?.kind === 'cell' && n.ports.find((q) => q.name === ref.port);
          if (!p) continue;
          const dist = Math.hypot(pt.x - (n.x + p.x), pt.y - (n.y + p.y));
          assert(dist <= 1.5, `${name}: ${e.id} の端点が ${ref.nodeKey}.${ref.port} から ${dist.toFixed(1)}px ずれ`);
        }
      }
      for (const n of d.nodes) {
        assert(n.x + n.width <= d.width && n.y + n.height <= d.height, `${name}: ${n.key} が図の範囲外`);
      }
    };
    for (const name of ['counter', 'counter_v2', 'gates', 'alu_top']) {
      const content = readFileSync(join(ROOT, `samples/${name}.json`), 'utf8');
      const nl = await createDefaultRegistry().import({ fileName: `${name}.json`, content });
      const mod = nl.modules[nl.topModule ?? Object.keys(nl.modules)[0]];
      const d = await layoutModule(mod, undefined, undefined, undefined, false, undefined, 10);
      check(name, d);
      // ドラッグ後の再配線: 全ノードの座標を保存し、各セルを 1 つずつ図の右外へ
      // 移した配置で再レイアウトしても、配線がノードやノード名を貫通しない
      const base = Object.fromEntries(d.nodes.map((n) => [n.key, { x: n.x, y: n.y }]));
      for (const cell of d.nodes.filter((n) => n.kind === 'cell')) {
        const positions = { ...base, [cell.key]: { x: d.width + 60, y: cell.y + 30 } };
        const moved = await layoutModule(mod, positions, undefined, undefined, false, undefined, 10);
        check(`${name}(${cell.key} を移動)`, moved);
      }
    }
  });

  console.log('CLI スモーク: 全テスト成功');
} catch (e) {
  console.error(`失敗:\n${e.stack}`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
