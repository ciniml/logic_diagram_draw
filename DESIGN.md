# 設計メモ

PLAN.md の要件に対する実装方針。現状は MVP(ネットリスト読込 → 自動レイアウト → SVG 表示)まで実装済み。

## 全体アーキテクチャ

```
HDL (SystemVerilog / Veryl)
   │  外部ツール (Yosys 等) でネットリスト生成      ← 将来: YoWASP でブラウザ内実行
   ▼
ネットリストファイル (Yosys JSON など)
   │  インポータ抽象化レイヤ (src/netlist/importer.ts)
   ▼
中立ネットリストモデル (src/netlist/model.ts)      ← アプリ本体はこれだけを参照
   │  接続抽出 (src/netlist/connectivity.ts)
   ▼
自動レイアウト (src/layout/layout.ts, elkjs)       ← 将来: スタイルファイルの座標で固定
   ▼
SVG 描画 (src/components/SchematicView.tsx)        ← 将来: 編集操作・エクスポート
```

設計の核は 2 つの分離:

1. **ネットリスト形式からの分離** — アプリ本体は特定ツール(Yosys)の形式に依存しない
2. **ネットリストとスタイルの分離** — 図の配置・見た目は別ファイルに保存し、ネットリスト再生成後も維持する(未実装、下記)

## ネットリストインポートの抽象化

Yosys 以外のツール(他の合成ツール、EDIF、独自形式など)へ将来対応するため、
インポートは以下の 3 層に分かれる。

- **中立モデル** (`src/netlist/model.ts`): `Netlist / Module / Cell / ModulePort / BitId`。
  ビット単位の信号 ID で接続を表現(Yosys と同じ粒度だが形式非依存)。定数ビットは
  `'0' | '1' | 'x' | 'z'` の文字列。
- **インポータインターフェイス** (`src/netlist/importer.ts`): `NetlistImporter`
  (`id / displayName / fileExtensions / canImport() / import()`)と `ImporterRegistry`。
  レジストリが拡張子・内容から自動判別して取り込む。取り込み元は `Netlist.source` に記録。
- **実装** (`src/netlist/importers/yosysJson.ts`): Yosys `write_json` 形式。
  新形式は `NetlistImporter` を実装して `src/netlist/registry.ts` に 1 行登録するだけ。

ネットリスト**生成**(HDL → ネットリスト)も同様に抽象化されている
(`src/netlist/generator.ts` の `NetlistGenerator` / `GeneratorRegistry`)。
生成器は中立モデルを直接作らず、必ず「ネットリスト形式のファイル内容」を返して
既存のインポータ経路を通す(形式が単一の真実であり続けるように)。

- **Yosys WASM 生成器** (`src/netlist/generators/yosysWasm.ts`): YoWASP
  (`@yowasp/yosys`、WASM 約 43MB)をブラウザ内で実行する。「HDL を開く」で
  .v/.sv を選ぶと `read_verilog -sv → hierarchy -auto-top → proc → opt_clean →
  write_json` を実行し、生成された Yosys JSON をインポートする。本体は動的
  import で遅延ロード。Vite では `optimizeDeps.exclude` が必要(vite.config.ts)。
  動作確認用サンプル: `samples/counter.sv`。
- 外部で生成した JSON を「ネットリストを開く」から読む経路も従来どおり。
- Veryl は公式トランスパイラで SystemVerilog へ変換してから読み込む想定
  (将来: Veryl 用ジェネレータの追加)。

## レイアウト

- elkjs の layered アルゴリズム(direction=RIGHT、直交配線、FIXED_SIDE ポート制約)。
- `connectivity.ts` がビット単位の接続を (ドライバポート, シンクポート) ごとに束ね、
  バス 1 本 = エッジ 1 本にする。ネット名はツールチップ・表示用に引き当てる。
- 将来の手動配置: スタイルファイルに座標を持つノードは ELK の interactive モードで固定し、
  新規セルだけ自動配置する差分レイアウトにする。

## スタイルファイル (`src/style/styleDoc.ts`)

- `{version: 1, modules: {<モジュール名>: {nodes: {<キー>: {x, y}}}}}` の JSON。
  キーはセルのインスタンス名、モジュール境界ポートは `port:<名前>`。
- ノードをドラッグすると全ノードの座標がスタイル文書に記録され、レイアウトは
  ELK の interactive モード(cycleBreaking / layering / crossingMinimization /
  nodePlacement = INTERACTIVE)で保存座標を尊重する。ネットリストに無いキーは
  孤児としてファイルに保持し続ける(名前変更後の復旧用)。
- ノード(セル/境界ポート)はクリック選択でき、プロパティパネルから塗り色・表示名
  (`NodeStyle.label`、インスタンス名の代替表示)を指定できる。
  エッジのクリックはネット単位の選択になり、ネット名キー(無名ネットはエッジ ID)で
  配線色を指定できる。色はスタイル文書(`NodeStyle.color` / `nets.<名前>.color`)に
  保存され、SVG/PNG エクスポートにも反映される。座標は色だけ付けたノードでは未設定の
  ままにできる(`x`/`y` は省略可)。
- **グリッドとスナップ**: ツールバーからグリッド表示・スナップの ON/OFF とサイズ
  (5/10/20px)を切替できる。スナップはノードのドラッグとウェイポイントの操作に
  かかる(自動レイアウト結果には適用しない)。グリッドは画面のみでエクスポートには
  含まれない。設定はセッション内のみ(永続化しない)。
- **複数選択と整列**: Shift+クリックでノードを複数選択でき、まとめてドラッグ移動
  できる。プロパティパネルから 左/右/上/下/左右中央/上下中央 揃えと
  水平/垂直の等間隔配置(3 個以上)が可能。結果は通常の移動と同様に
  スタイル文書へ保存される。
- **手動配線経路**: 選択中のエッジをドラッグするとウェイポイントを挿入して手動経路化
  できる(ハンドルのドラッグで移動、ダブルクリックで削除、パネルからネット単位で
  リセット)。経路は `nets.<名前>.routes`(エッジ端点キー → 座標列)に保存され、
  端点はノード移動に自動追従する。注意: 端点キーにセル名を含むため、セル改名時の
  経路引き継ぎは未対応(孤児経路は無視される)。
- 「スタイル保存 / スタイル読込」でダウンロード / ファイル選択により入出力。
- **ネットリスト差し替えへの追従** (`src/style/reconcile.ts`): Yosys の自動生成
  セル名(`$add$counter.v:10$1` 等)はソース行がずれるだけで別名になるため、
  保存時に各セルへヒント(種別 + 接続ネット名)を記録し、読込時は
  ①キー完全一致 → ②ヒントの Jaccard 類似度(閾値 0.5)による改名復旧、の順で
  突き合わせる。復旧時は文書のキーを新名へ移行し通知を表示。対応が取れない
  エントリは孤児として警告表示しつつ文書には保持する。
  検証用サンプル: `samples/counter_v2.json`(counter.json の全セル改名 +
  ビット番号振り直し版。ドラッグ → v2 読込で配置がそのまま維持される)。
- 将来: 配線経路・色・シンボル割付もここへ。階層インスタンスパスキーへの拡張は
  トップダウン階層表示を入れるときに検討。

## シンボル (`src/symbols/symbols.ts`)

- `SymbolDef` = 形状(SVG プリミティブ: path/circle/text)+ ピン定義(名前・固定座標・辺)
  の純データ。組み込みで AND/OR/XOR/NOT/MUX/DFF の MIL 風シンボルを持つ
  (表示確認用サンプル: `samples/gates.json`)。
- セル種別 → シンボルの割付テーブルで引き当て、セルのポート名集合がピン名集合と
  過不足なく一致する場合のみ適用。一致しないセル・未知プリミティブ・下位モジュールは
  「箱 + IEC 風ラベル」にフォールバックするので、任意のネットリストを表示できる。
- シンボル付きセルはレイアウトで ELK の FIXED_POS ポート制約を使い、配線が
  ピン定義どおりの位置に接続される(MUX の S ピンは下辺、など)。
- **ユーザー定義ライブラリ**: 「シンボル読込」で `{symbols: SymbolDef[], typeMap: {...}}`
  形式の JSON を読み込み、組み込み分へ上書きマージする(例: `samples/symbols.sample.json`
  は `$add` を丸 + 記号の加算器シンボルにする)。
- **セル個別の割付**: セル選択時のプロパティパネルで「自動(種別割付)/ 箱 /
  ピン名が一致するシンボル」を選択でき、`NodeStyle.symbol`(シンボル ID または
  'none')としてスタイル文書に保存される。
- **シンボルエディタ** (`src/components/SymbolEditor.tsx`): SymbolDef の JSON を
  ライブプレビュー(ピン位置マーカー付き)を見ながら編集し、セッションの
  ライブラリへ登録・JSON 書き出しできる。既存シンボルの複製から始められる。
  グラフィカルな形状編集(マウスでの作図)は将来の拡張。
- 将来: グラフィカルなシンボル作図、ライブラリの自動永続化(現状は書き出し/読込)。

## Rust 化への備え(調査結果の要約)

フル TS で進め、必要になったらコアのみ Rust/WASM 化できる構成を保つ:

- コア(インポート・接続抽出・レイアウト)は「JSON 化可能なデータ入出力の純関数」に
  閉じておく(現行構成はこの方針)。後日 wasm-bindgen 実装へ差し替え可能。
- レイアウトは ELK 相当の Rust 実装(elkrs / elk-rs)が 2026 年時点で未成熟なため、
  elkjs 依存を `src/layout/` に閉じ込めて将来差し替えられるようにする。
- PNG エクスポートは resvg(Rust 製)の WASM 版 `@resvg/resvg-wasm` を採用予定。
  Canvas 経由より出力の再現性が高く、この部分は実質 Rust 化済みになる。

## 実装済み機能

- ネットリスト読込(Yosys JSON)、モジュール選択、自動レイアウト、SVG 表示
- パン/ズーム、ノードのドラッグ移動(ドラッグ中は接続エッジが破線の直線で追従、
  確定時に ELK interactive で再レイアウト)
- スタイルファイルの保存/読込(配置の永続化)
- 階層ナビゲーション(下位モジュールのセルをダブルクリックで下降、パンくずで復帰)
- SVG / PNG エクスポート(`src/export/exportImage.tsx`。PNG は canvas ラスタライズ、
  将来 resvg-wasm へ置換予定)

## 今後のステップ

1. グラフィカルなシンボル作図(マウス編集)、ライブラリの自動永続化
2. 手動配線経路のセル改名追従(reconcile との統合)
3. Veryl 統合(Veryl → SV 変換のブラウザ内実行 or CLI 連携)
4. PNG エクスポートの resvg-wasm 化

## テスト

- ヘッドレス E2E: playwright-core + システム Chrome(`/usr/bin/google-chrome`)で
  読込・ドラッグ・保存/読込・エクスポート・階層下降を確認済み(スクリプトは
  セッションのスクラッチパッドにあり、必要ならリポジトリへ移す)。

## 開発コマンド

- `npm run dev` — 開発サーバ
- `npm run build` — 型チェック + 本番ビルド
- 動作確認: ツールバーの「サンプル読込」で 4bit カウンタを表示。
  `samples/` にファイルとしてのサンプル(counter.json / alu_top.json)もあり、
  「ネットリストを開く」から読み込める
