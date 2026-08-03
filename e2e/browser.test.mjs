/**
 * ブラウザ E2E: Vite dev サーバを起動し、システム Chrome(playwright-core)で
 * 主要フローを確認する。
 *
 *   node e2e/browser.test.mjs
 *
 * 前提: システムに Chrome があること(パスは環境変数 CHROME_BIN で上書き可、
 * 既定 /usr/bin/google-chrome)。失敗時は e2e/output/ にスクリーンショットを残す。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'e2e', 'output');
const PORT = 5187;
const BASE = `http://localhost:${PORT}`;
const CHROME = process.env.CHROME_BIN ?? '/usr/bin/google-chrome';

mkdirSync(OUT_DIR, { recursive: true });

const assert = (cond, message) => {
  if (!cond) throw new Error(`assertion failed: ${message}`);
};

/** transform="translate(x, y)" を {x, y} に読む */
const parseTranslate = (transform) => {
  const m = /translate\(([-\d.]+)[,\s]+([-\d.]+)\)/.exec(transform ?? '');
  assert(m, `translate が読めません: ${transform}`);
  return { x: Number(m[1]), y: Number(m[2]) };
};

const nodeSel = (key) => `g[data-node-key=${JSON.stringify(key)}]`;

const startDevServer = async () => {
  // detached: プロセスグループを分け、終了時にグループごと確実に殺す
  // (npm だけ死んで vite が孤児化すると、詰まったパイプで応答不能になる)
  const proc = spawn('npm', ['run', 'dev', '--', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  // 出力は読み捨てる(読み手がいないとパイプが詰まりサーバが固まる)
  proc.stdout.resume();
  proc.stderr.resume();
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE);
      if (res.ok) return proc;
    } catch {
      /* まだ起動していない */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  try {
    process.kill(-proc.pid, 'SIGTERM');
  } catch {
    proc.kill();
  }
  throw new Error('dev サーバが 30 秒以内に起動しませんでした');
};

const run = async () => {
  const server = await startDevServer();
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    acceptDownloads: true,
  });
  const page = await context.newPage();

  let current = '';
  const test = async (name, fn) => {
    current = name;
    await fn();
    console.log(`ok - ${name}`);
  };

  try {
    const ADD_V1 = '$add$counter.v:10$1';
    const DFF_V1 = '$dff$counter.v:8$3';
    const ADD_V2 = '$add$counter.v:14$2';

    let dragged;
    let dffBefore;

    await test('サンプル読込で図が描画される', async () => {
      await page.goto(`${BASE}/?sample=counter`);
      await page.waitForSelector(nodeSel(ADD_V1));
      const count = await page.locator('g[data-node-key]').count();
      assert(count === 6, `ノード数 6 のはずが ${count}`);
    });

    await test('ノードのドラッグで位置が移動し、他ノードは動かない', async () => {
      const node = page.locator(nodeSel(ADD_V1));
      const before = parseTranslate(await node.getAttribute('transform'));
      dffBefore = parseTranslate(
        await page.locator(nodeSel(DFF_V1)).getAttribute('transform'),
      );
      const box = await node.boundingBox();
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 60, cy + 30, { steps: 5 });
      await page.mouse.up();
      // ELK 再レイアウト完了を移動後の transform で待つ
      await page.waitForFunction(
        ({ sel, x0 }) => {
          const el = document.querySelector(sel);
          const m = /translate\(([-\d.]+)/.exec(el?.getAttribute('transform') ?? '');
          return m && Math.abs(Number(m[1]) - x0) > 30;
        },
        { sel: nodeSel(ADD_V1), x0: before.x },
      );
      dragged = parseTranslate(await node.getAttribute('transform'));
      assert(
        Math.abs(dragged.x - (before.x + 60)) <= 10 && Math.abs(dragged.y - (before.y + 30)) <= 10,
        `移動量が想定外: ${JSON.stringify({ before, dragged })}`,
      );
      const dffAfter = parseTranslate(
        await page.locator(nodeSel(DFF_V1)).getAttribute('transform'),
      );
      assert(
        dffAfter.x === dffBefore.x && dffAfter.y === dffBefore.y,
        `他ノードが動いた: ${JSON.stringify({ dffBefore, dffAfter })}`,
      );
    });

    await test('ネットリスト差し替えで改名セルの配置が復旧される', async () => {
      // サンプル選択プルダウン(ツールバー先頭の select)で v2 を読み込む
      await page.locator('header select').first().selectOption('counter_v2');
      await page.waitForSelector(nodeSel(ADD_V2));
      const notice = await page.locator('.notice').textContent();
      assert(notice?.includes('復旧'), `復旧通知が出ない: ${notice}`);
      const recovered = parseTranslate(
        await page.locator(nodeSel(ADD_V2)).getAttribute('transform'),
      );
      assert(
        Math.abs(recovered.x - dragged.x) <= 1 && Math.abs(recovered.y - dragged.y) <= 1,
        `ドラッグ位置が引き継がれない: ${JSON.stringify({ dragged, recovered })}`,
      );
    });

    await test('階層モジュールのインライン展開', async () => {
      await page.goto(`${BASE}/?sample=alu_top`);
      await page.waitForSelector(nodeSel('alu0'));
      await page.locator(nodeSel('alu0')).click();
      await page.getByLabel('内部を展開表示').check();
      await page.waitForSelector('g[data-node-key^="alu0/"]');
      const inner = await page.locator('g[data-node-key^="alu0/"]').count();
      assert(inner > 0, '展開後の内部ノードが見つからない');
    });

    await test('SVG エクスポート', async () => {
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'SVG', exact: true }).click();
      const download = await downloadPromise;
      assert(download.suggestedFilename().endsWith('.svg'), download.suggestedFilename());
      const content = readFileSync(await download.path(), 'utf8');
      assert(content.startsWith('<svg'), 'SVG で始まらない');
      assert(content.includes('</svg>'), 'SVG が閉じていない');
    });

    await test('PNG エクスポート(resvg-wasm)', async () => {
      // 初回は wasm + フォント(約 12MB)の取得があるため長めに待つ
      const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
      await page.getByRole('button', { name: 'PNG', exact: true }).click();
      const download = await downloadPromise;
      const buf = readFileSync(await download.path());
      assert(
        buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50,
        'PNG マジックナンバーで始まらない',
      );
    });

    console.log('browser E2E: 全テスト成功');
  } catch (e) {
    const shot = join(OUT_DIR, 'failure.png');
    await page.screenshot({ path: shot }).catch(() => {});
    console.error(`失敗: ${current}\n${e.stack}\nスクリーンショット: ${shot}`);
    process.exitCode = 1;
  } finally {
    await browser.close();
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      server.kill();
    }
  }
};

await run();
