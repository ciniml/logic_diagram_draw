# logic_diagram_draw

論理回路のブロック図・回路図を描くための Web ブラウザ上のドロー系ツール。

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
- 「サンプル読込」ボタンまたは `http://localhost:5173/?sample` で組み込みサンプルを表示
- ノードはドラッグで移動でき、「スタイル保存 / スタイル読込」で配置を永続化
- 下位モジュールのセルをダブルクリックで階層を下降、パンくずで復帰
- SVG / PNG ボタンで画像エクスポート

Yosys でのネットリスト生成例:

```bash
yosys -p "read_verilog foo.v; prep -top foo; write_json foo.json"
```

## 開発

- `npm run build` — 型チェック + 本番ビルド
- 要 Node.js 20/21 系(Vite 6 に固定中。詳細は DESIGN.md)
