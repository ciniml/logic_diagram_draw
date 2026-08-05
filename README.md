# logic_diagram_draw

論理回路のブロック図・回路図を描くための Web ブラウザ上のドロー系ツール。

**デモ: https://www.fugafuga.org/logic_diagram_draw/?sample=counter**

draw.io のようにすべてを手で描くのではなく、SystemVerilog / Veryl から生成した
ネットリストを読み込んで回路図を自動生成し、配置などのスタイル情報だけを
ネットリストとは別ファイルで管理する(ネットリストを再生成しても図が崩れない)。

詳細な要件は [PLAN.md](PLAN.md)、設計は [DESIGN.md](DESIGN.md) を参照。

## 使い方

```bash
npm install
npm run dev   # http://localhost:5173
```

- 「ネットリストを開く」で Yosys `write_json` 形式の JSON を読み込む
  (`samples/counter.json`, `samples/alu_top.json` が試用サンプル)
- 「HDL を開く」で .v/.sv を直接読み込む(ブラウザ内 Yosys でネットリスト生成)。
  複数ファイルのデザインは Ctrl/Shift クリックでまとめて選択するか、zip で渡す。
  「ネットリスト保存」で合成結果の JSON を保存できる。
  定義の無いモジュールはポート接続から向きを推定したブラックボックスとして描画
- 「サンプル読込」ボタンまたは `http://localhost:5173/?sample` で組み込みサンプルを表示
- ノードはドラッグで移動でき、「スタイル保存 / スタイル読込」で配置を永続化
- 下位モジュールのセルをダブルクリックで階層を下降、パンくずで復帰
- SVG / PNG ボタンで画像エクスポート

Yosys でのネットリスト生成例:

```bash
yosys -p "read_verilog foo.v; prep -top foo; write_json foo.json"
```

## CLI

ネットリスト JSON または HDL + スタイル JSON から SVG / PNG を生成できる。
単一バイナリは [Releases](https://github.com/ciniml/logic_diagram_draw/releases)
からダウンロード(Linux x64/arm64、macOS x64/arm64、Windows x64)。

```bash
diagram-cli design.json -s style.json -o out.svg
diagram-cli design.sv --png -o out.png            # HDL 直接入力(内蔵 Yosys)
diagram-cli top.sv sub.sv --emit-netlist top.json # 複数 HDL + 合成結果の保存
diagram-cli design.zip                            # zip にまとめた HDL 一式
```

開発環境では `npm run cli -- <入力> ...`([Bun](https://bun.sh) が必要)。

## 開発

- `npm run build` — 型チェック + 本番ビルド
- `npm run e2e` / `npm run e2e:cli` — E2E テスト(要システム Chrome / Bun)
- `npm run build:cli:full` — CLI 単一バイナリのビルド(要 Bun)
- 要 Node.js 20/21 系(Vite 6 に固定中。詳細は DESIGN.md)
