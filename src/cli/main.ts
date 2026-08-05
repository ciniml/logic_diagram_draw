/**
 * CLI 本体: ネットリスト(Yosys JSON)または HDL(.v/.sv)+ スタイル JSON から
 * SVG を生成する。ブラウザ UI と同じ変換(toDiagram)・レイアウトを共有する。
 *
 * 実行系は Bun を想定(HDL 入力の Yosys WASM が Node 21 では動かないため)。
 * ネットリスト JSON 入力のみなら Node/Deno でも動作する。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createDefaultGenerators, createDefaultRegistry } from '../netlist/registry';
import type { Netlist } from '../netlist/model';
import { layoutModule } from '../layout/layout';
import { emptyStyleDoc, parseStyleDoc, renameModuleStyles, type StyleDoc } from '../style/styleDoc';
import { getModuleNodes } from '../style/styleDoc';
import { reconcileStyle } from '../style/reconcile';
import { extractHdlFromZip, isZipFileName } from '../netlist/archive';
import { diagramStylesFromStyle, layoutInputsFromStyle } from '../style/toDiagram';
import { createSymbolContext, parseSymbolLibrary } from '../symbols/symbols';
import { diagramToSvgString } from '../export/exportImage';

const USAGE = `使い方: diagram-cli <入力>... [オプション]

入力: ネットリスト JSON(Yosys write_json)、HDL(.v / .sv)、または
      HDL をまとめた zip。
      HDL は複数ファイル指定可(トップモジュールは hierarchy -auto-top が推定)

オプション:
  -s, --style <file>    スタイル JSON(ブラウザ UI で保存したもの)
  -o, --out <file>      出力パス(既定: 先頭入力名.svg。拡張子 .png で PNG 出力)
  -m, --module <name>   対象モジュール(既定: トップモジュール)
      --emit-netlist <file>  HDL から生成したネットリスト JSON も保存する
      --png             PNG で出力する(-o の拡張子が .png でも同じ)
      --scale <n>       PNG の拡大率(既定: 2)
      --symbols <file>  ユーザー定義シンボルライブラリ JSON
      --hide-names      ノード名ラベルを表示しない
      --no-grid-snap    自動配置のグリッド吸着(10px)を無効化
  -h, --help            このヘルプ
`;

interface CliOptions {
  inputs: string[];
  style?: string;
  out?: string;
  module?: string;
  symbols?: string;
  emitNetlist?: string;
  hideNames: boolean;
  gridSnap: boolean;
  png: boolean;
  scale: number;
}

const parseArgs = (argv: string[]): CliOptions => {
  const opts: CliOptions = { inputs: [], hideNames: false, gridSnap: true, png: false, scale: 2 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} に値がありません`);
      return v;
    };
    if (a === '-h' || a === '--help') {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (a === '-s' || a === '--style') opts.style = next();
    else if (a === '-o' || a === '--out') opts.out = next();
    else if (a === '-m' || a === '--module') opts.module = next();
    else if (a === '--symbols') opts.symbols = next();
    else if (a === '--emit-netlist') opts.emitNetlist = next();
    else if (a === '--png') opts.png = true;
    else if (a === '--scale') opts.scale = Number(next());
    else if (a === '--hide-names') opts.hideNames = true;
    else if (a === '--no-grid-snap') opts.gridSnap = false;
    else if (a.startsWith('-')) throw new Error(`不明なオプション: ${a}\n\n${USAGE}`);
    else opts.inputs.push(a);
  }
  if (opts.inputs.length === 0) throw new Error(USAGE);
  return opts;
};

/**
 * 入力ファイルを読み、HDL なら Yosys でネットリスト化してから取り込む。
 * 複数入力は HDL のみ許可(まとめて 1 デザインとして合成する)。
 */
const loadNetlist = async (
  inputPaths: string[],
  emitNetlist?: string,
): Promise<Netlist> => {
  const files = inputPaths.flatMap((p) =>
    isZipFileName(p)
      ? extractHdlFromZip(new Uint8Array(readFileSync(p)))
      : [{ fileName: basename(p), content: readFileSync(p, 'utf8') }],
  );
  const generators = createDefaultGenerators();
  const importers = createDefaultRegistry();
  const isHdl = (f: { fileName: string; content: string }) => Boolean(generators.findFor(f));
  if (files.some(isHdl)) {
    if (!files.every(isHdl)) {
      throw new Error('HDL とネットリスト JSON は同時に指定できません');
    }
    process.stderr.write('Yosys でネットリストを生成中...\n');
    const result = await generators.generate({ ...files[0], extraFiles: files.slice(1) });
    if (emitNetlist !== undefined) {
      writeFileSync(emitNetlist, result.content);
      process.stderr.write(`合成結果のネットリストを ${emitNetlist} に保存しました\n`);
    }
    return importers.import(
      { fileName: result.fileName, content: result.content },
      result.importerId,
    );
  }
  if (files.length > 1) {
    throw new Error('ネットリスト JSON の入力は 1 ファイルだけ指定してください');
  }
  if (emitNetlist !== undefined) {
    process.stderr.write('警告: --emit-netlist は HDL 入力時のみ有効です(無視します)\n');
  }
  return importers.import(files[0]);
};

export const runCli = async (argv: string[]): Promise<void> => {
  const opts = parseArgs(argv);
  const netlist = await loadNetlist(opts.inputs, opts.emitNetlist);

  const moduleName = opts.module ?? netlist.topModule ?? Object.keys(netlist.modules)[0];
  const module = netlist.modules[moduleName];
  if (!module) {
    const names = Object.keys(netlist.modules).join(', ');
    throw new Error(`モジュール ${moduleName} が見つかりません(候補: ${names})`);
  }

  let styleDoc: StyleDoc = opts.style
    ? parseStyleDoc(readFileSync(opts.style, 'utf8'))
    : emptyStyleDoc();

  // 改名セルの配置復旧(UI と同じ挙動。CLI ではメモリ上でキーを移行するだけ)
  let rec = reconcileStyle(module, getModuleNodes(styleDoc, moduleName) ?? {});
  if (rec.recovered.length > 0) {
    process.stderr.write(`改名セルの配置を ${rec.recovered.length} 件復旧しました\n`);
    styleDoc = renameModuleStyles(styleDoc, moduleName, rec.recovered);
    rec = reconcileStyle(module, getModuleNodes(styleDoc, moduleName) ?? {});
  }
  for (const key of rec.orphans) {
    process.stderr.write(`警告: スタイル中の ${key} は現在のネットリストに存在しません\n`);
  }

  const symbolLibrary = opts.symbols
    ? parseSymbolLibrary(readFileSync(opts.symbols, 'utf8'))
    : undefined;
  const inputs = layoutInputsFromStyle(styleDoc, moduleName);
  const symbolCtx = createSymbolContext(symbolLibrary, inputs.symbolOverrides);

  const diagram = await layoutModule(
    module,
    rec.positions,
    symbolCtx,
    {
      modules: netlist.modules,
      expandedKeys: inputs.expandedKeys,
      portPositions: inputs.portPositions,
    },
    false,
    inputs.orientations,
    opts.gridSnap ? 10 : undefined,
  );

  const svg = diagramToSvgString(
    diagram,
    diagramStylesFromStyle(styleDoc, moduleName, { hideNodeLabels: opts.hideNames }),
  );
  const asPng = opts.png || opts.out?.toLowerCase().endsWith('.png') === true;
  const outPath =
    opts.out ?? opts.inputs[0].replace(/\.[^.]+$/, '') + (asPng ? '.png' : '.svg');
  if (asPng) {
    // resvg-wasm + 同梱フォント(Bun 専用: 資産の埋め込み import を使うため)
    const [{ loadResvgAssets }, { initRasterizer, svgToPngBytes }] = await Promise.all([
      import('./resvgAssets.mjs'),
      import('../export/rasterize'),
    ]);
    const assets = loadResvgAssets();
    await initRasterizer(assets.wasm, assets.fonts);
    writeFileSync(outPath, await svgToPngBytes(svg, opts.scale));
  } else {
    writeFileSync(outPath, svg);
  }
  process.stderr.write(
    `${outPath} を出力しました(${moduleName}: ` +
      `${Math.ceil(diagram.width)}x${Math.ceil(diagram.height)}, ` +
      `ノード ${diagram.nodes.length}, エッジ ${diagram.edges.length})\n`,
  );
};
