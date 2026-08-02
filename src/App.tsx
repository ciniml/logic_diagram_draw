import { useCallback, useEffect, useMemo, useState } from 'react';
import './App.css';
import { createDefaultGenerators, createDefaultRegistry } from './netlist/registry';
import type { Netlist } from './netlist/model';
import { layoutModule, type LaidOutDiagram, type LaidOutNode, type Point } from './layout/layout';
import { SchematicView, type DiagramStyles, type Selection } from './components/SchematicView';
import { sampleCounterJson } from './samples/counter';
import {
  emptyStyleDoc,
  getModuleNets,
  getModuleNodes,
  parseStyleDoc,
  renameModuleNodes,
  serializeStyleDoc,
  withModuleNodes,
  withNetStyle,
  withNodeStyle,
  type StyleDoc,
} from './style/styleDoc';
import { computeCellHints, reconcileStyle } from './style/reconcile';
import {
  createSymbolContext,
  parseSymbolLibrary,
  pinsMatch,
  type SymbolDef,
  type SymbolLibraryFile,
} from './symbols/symbols';
import { diagramToPngBlob, diagramToSvgString, downloadBlob } from './export/exportImage';
import { SymbolEditor } from './components/SymbolEditor';

const registry = createDefaultRegistry();
const generators = createDefaultGenerators();

/** 隠し file input を開いてテキストを読む */
const pickTextFile = (accept: string): Promise<{ content: string; fileName: string } | null> =>
  new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = async () => {
      const file = input.files?.[0];
      resolve(file ? { content: await file.text(), fileName: file.name } : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });

export default function App() {
  const [netlist, setNetlist] = useState<Netlist | null>(null);
  /** 階層パス(表示中モジュールは末尾)。例: ['alu_top', 'alu'] */
  const [modulePath, setModulePath] = useState<string[]>([]);
  const [diagram, setDiagram] = useState<LaidOutDiagram | null>(null);
  const [styleDoc, setStyleDoc] = useState<StyleDoc>(emptyStyleDoc());
  const [orphans, setOrphans] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [symbolLibrary, setSymbolLibrary] = useState<SymbolLibraryFile | undefined>(undefined);
  const [symbolEditorOpen, setSymbolEditorOpen] = useState(false);
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');

  const moduleName = modulePath[modulePath.length - 1] ?? '';
  const moduleNames = useMemo(() => (netlist ? Object.keys(netlist.modules) : []), [netlist]);
  const baseName = (netlist?.name ?? 'diagram').replace(/[^\w.-]/g, '_');

  const loadNetlist = useCallback(async (content: string, fileName?: string) => {
    try {
      const nl = await registry.import({ content, fileName });
      setNetlist(nl);
      const top = nl.topModule ?? Object.keys(nl.modules)[0];
      setModulePath(top ? [top] : []);
      setSelection(null);
      setError('');
      setNotice('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const openNetlist = useCallback(async () => {
    const picked = await pickTextFile('.json');
    if (picked) await loadNetlist(picked.content, picked.fileName);
  }, [loadNetlist]);

  /** HDL を開き、ジェネレータ(Yosys WASM 等)でネットリストを生成して読み込む */
  const openHdl = useCallback(async () => {
    const accept = generators.acceptExtensions().map((ext) => `.${ext}`).join(',');
    const picked = await pickTextFile(accept);
    if (!picked) return;
    setError('');
    setNotice('ネットリストを生成中…(初回は WASM の読込に時間がかかります)');
    try {
      const result = await generators.generate({
        fileName: picked.fileName,
        content: picked.content,
      });
      await loadNetlist(result.content, result.fileName);
      setNotice(`${picked.fileName} からネットリストを生成しました`);
    } catch (e) {
      setNotice('');
      setError((e as Error).message.slice(0, 300));
    }
  }, [loadNetlist]);

  // ?sample 付き URL でサンプルを自動読込(動作確認・デモ用)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('sample')) {
      void loadNetlist(sampleCounterJson, 'counter.json');
    }
  }, [loadNetlist]);

  const symbolCtx = useMemo(() => {
    const overrides: Record<string, string> = {};
    for (const [key, style] of Object.entries(getModuleNodes(styleDoc, moduleName) ?? {})) {
      if (style.symbol) overrides[key] = style.symbol;
    }
    return createSymbolContext(symbolLibrary, overrides);
  }, [styleDoc, moduleName, symbolLibrary]);

  useEffect(() => {
    const module = netlist?.modules[moduleName];
    if (!module) {
      setDiagram(null);
      setOrphans([]);
      return;
    }
    const { positions, recovered, orphans } = reconcileStyle(
      module,
      getModuleNodes(styleDoc, moduleName) ?? {},
    );
    if (recovered.length > 0) {
      // 改名セルを復旧できたら文書側のキーも新名へ移行(再レンダで再レイアウトされる)
      setStyleDoc((prev) => renameModuleNodes(prev, moduleName, recovered));
      setNotice(`改名セルの配置を ${recovered.length} 件復旧しました`);
      return;
    }
    setOrphans(orphans);
    let cancelled = false;
    layoutModule(module, positions, symbolCtx)
      .then((d) => {
        if (!cancelled) setDiagram(d);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(`layout failed: ${e.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [netlist, moduleName, styleDoc, symbolCtx]);

  const diagramStyles = useMemo<DiagramStyles>(() => {
    const nodes = getModuleNodes(styleDoc, moduleName) ?? {};
    const nodeColors: Record<string, string> = {};
    const nodeLabels: Record<string, string> = {};
    for (const [key, style] of Object.entries(nodes)) {
      if (style.color) nodeColors[key] = style.color;
      if (style.label) nodeLabels[key] = style.label;
    }
    const netColors: Record<string, string> = {};
    const netRoutes: Record<string, Record<string, Point[]>> = {};
    for (const [key, style] of Object.entries(getModuleNets(styleDoc, moduleName) ?? {})) {
      if (style.color) netColors[key] = style.color;
      if (style.routes && Object.keys(style.routes).length > 0) netRoutes[key] = style.routes;
    }
    return { nodeColors, netColors, nodeLabels, netRoutes };
  }, [styleDoc, moduleName]);

  const selectionColor =
    selection?.kind === 'node'
      ? (diagramStyles.nodeColors?.[selection.key] ?? '')
      : selection?.kind === 'net'
        ? (diagramStyles.netColors?.[selection.key] ?? '')
        : '';

  const setSelectionColor = useCallback(
    (color: string | undefined) => {
      if (!selection) return;
      setStyleDoc((prev) =>
        selection.kind === 'node'
          ? withNodeStyle(prev, moduleName, selection.key, { color })
          : withNetStyle(prev, moduleName, selection.key, { color }),
      );
    },
    [selection, moduleName],
  );

  const selectionLabel =
    selection?.kind === 'node' ? (diagramStyles.nodeLabels?.[selection.key] ?? '') : '';

  const setSelectionLabel = useCallback(
    (label: string) => {
      if (selection?.kind !== 'node') return;
      setStyleDoc((prev) =>
        withNodeStyle(prev, moduleName, selection.key, { label: label || undefined }),
      );
    },
    [selection, moduleName],
  );

  /** ウェイポイント編集の確定(空配列は経路削除) */
  const onRouteChanged = useCallback(
    (netKey: string, routeKey: string, points: Point[]) => {
      setStyleDoc((prev) => {
        const routes = { ...getModuleNets(prev, moduleName)?.[netKey]?.routes };
        if (points.length > 0) routes[routeKey] = points;
        else delete routes[routeKey];
        return withNetStyle(prev, moduleName, netKey, {
          routes: Object.keys(routes).length > 0 ? routes : undefined,
        });
      });
    },
    [moduleName],
  );

  const selectionHasRoutes =
    selection?.kind === 'net' &&
    Object.keys(diagramStyles.netRoutes?.[selection.key] ?? {}).length > 0;

  const clearSelectionRoutes = useCallback(() => {
    if (selection?.kind !== 'net') return;
    setStyleDoc((prev) => withNetStyle(prev, moduleName, selection.key, { routes: undefined }));
  }, [selection, moduleName]);

  /** ドラッグ確定: 現在の全ノード座標 + 移動先をスタイル文書へ記録 */
  const onNodeMoved = useCallback(
    (key: string, x: number, y: number) => {
      const module = netlist?.modules[moduleName];
      if (!diagram || !module) return;
      // 全ノードの座標に加え、改名復旧用のヒント(種別 + 接続ネット名)も記録する
      const hints = computeCellHints(module);
      setStyleDoc((prev) => {
        const prevNodes = getModuleNodes(prev, moduleName) ?? {};
        const nodes = Object.fromEntries(
          diagram.nodes.map((n) => [
            n.key,
            { ...prevNodes[n.key], x: n.x, y: n.y, hint: hints.get(n.key) },
          ]),
        );
        nodes[key] = { ...nodes[key], x, y };
        return withModuleNodes(prev, moduleName, nodes);
      });
    },
    [diagram, netlist, moduleName],
  );

  /** セルのダブルクリックで下位モジュールへ潜る */
  const onCellDoubleClick = useCallback(
    (node: LaidOutNode) => {
      if (node.kind === 'cell' && node.cellType && netlist?.modules[node.cellType]) {
        setModulePath((path) => [...path, node.cellType!]);
      }
    },
    [netlist],
  );

  const loadSymbols = useCallback(async () => {
    const picked = await pickTextFile('.json');
    if (!picked) return;
    try {
      setSymbolLibrary(parseSymbolLibrary(picked.content));
      setNotice('シンボルライブラリを読み込みました');
      setError('');
    } catch (e) {
      setError(`symbol library load failed: ${(e as Error).message}`);
    }
  }, []);

  /** エディタで作ったシンボルをセッションライブラリへ登録(同 ID は置換) */
  const applySymbol = useCallback((def: SymbolDef) => {
    setSymbolLibrary((prev) => ({
      ...prev,
      symbols: [...(prev?.symbols ?? []).filter((s) => s.id !== def.id), def],
    }));
  }, []);

  const exportSymbols = useCallback(() => {
    if (!symbolLibrary) return;
    downloadBlob(
      new Blob([JSON.stringify(symbolLibrary, null, 2) + '\n'], { type: 'application/json' }),
      'symbols.json',
    );
  }, [symbolLibrary]);

  /** 選択中セルの情報(シンボル割付 UI 用) */
  const selectedCell = useMemo(() => {
    if (selection?.kind !== 'node') return null;
    const cell = netlist?.modules[moduleName]?.cells.find((c) => c.name === selection.key);
    if (!cell) return null;
    const portNames = cell.ports.map((p) => p.name);
    const candidates = [...symbolCtx.symbols.values()]
      .filter((def) => pinsMatch(def, portNames))
      .map((def) => def.id);
    const assigned = getModuleNodes(styleDoc, moduleName)?.[selection.key]?.symbol ?? '';
    return { cell, candidates, assigned };
  }, [selection, netlist, moduleName, symbolCtx, styleDoc]);

  const setSelectionSymbol = useCallback(
    (symbolId: string) => {
      if (selection?.kind !== 'node') return;
      setStyleDoc((prev) =>
        withNodeStyle(prev, moduleName, selection.key, {
          symbol: symbolId === '' ? undefined : symbolId,
        }),
      );
    },
    [selection, moduleName],
  );

  const saveStyle = useCallback(() => {
    downloadBlob(
      new Blob([serializeStyleDoc(styleDoc)], { type: 'application/json' }),
      `${baseName}.style.json`,
    );
  }, [styleDoc, baseName]);

  const loadStyle = useCallback(async () => {
    const picked = await pickTextFile('.json');
    if (!picked) return;
    try {
      setStyleDoc(parseStyleDoc(picked.content));
      setError('');
    } catch (e) {
      setError(`style load failed: ${(e as Error).message}`);
    }
  }, []);

  const exportSvg = useCallback(() => {
    if (!diagram) return;
    downloadBlob(
      new Blob([diagramToSvgString(diagram, diagramStyles)], { type: 'image/svg+xml' }),
      `${baseName}.${moduleName}.svg`,
    );
  }, [diagram, diagramStyles, baseName, moduleName]);

  const exportPng = useCallback(async () => {
    if (!diagram) return;
    try {
      downloadBlob(await diagramToPngBlob(diagram, diagramStyles), `${baseName}.${moduleName}.png`);
    } catch (e) {
      setError(`PNG export failed: ${(e as Error).message}`);
    }
  }, [diagram, diagramStyles, baseName, moduleName]);

  return (
    <div className="app">
      <header className="toolbar">
        <strong>logic_diagram_draw</strong>
        <button onClick={openNetlist}>ネットリストを開く</button>
        <button onClick={openHdl}>HDL を開く</button>
        <button onClick={() => loadNetlist(sampleCounterJson, 'counter.json')}>サンプル読込</button>
        {moduleNames.length > 0 && (
          <select value={moduleName} onChange={(e) => setModulePath([e.target.value])}>
            {moduleNames.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        {netlist && (
          <>
            <span className="separator" />
            <button onClick={saveStyle}>スタイル保存</button>
            <button onClick={loadStyle}>スタイル読込</button>
            <button onClick={loadSymbols}>シンボル読込</button>
            <button onClick={() => setSymbolEditorOpen(true)}>シンボル編集</button>
            <span className="separator" />
            <button onClick={exportSvg} disabled={!diagram}>
              SVG
            </button>
            <button onClick={exportPng} disabled={!diagram}>
              PNG
            </button>
          </>
        )}
        {notice && <span className="notice">{notice}</span>}
        {orphans.length > 0 && (
          <span
            className="warning"
            title={`ネットリスト側に対応が見つからないスタイル: ${orphans.join(', ')}`}
          >
            孤児スタイル {orphans.length} 件
          </span>
        )}
        {error && <span className="error">{error}</span>}
      </header>
      {modulePath.length > 1 && (
        <nav className="breadcrumbs">
          {modulePath.map((name, i) => (
            <span key={`${name}:${i}`}>
              {i > 0 && ' › '}
              {i < modulePath.length - 1 ? (
                <a href="#" onClick={(e) => (e.preventDefault(), setModulePath(modulePath.slice(0, i + 1)))}>
                  {name}
                </a>
              ) : (
                <strong>{name}</strong>
              )}
            </span>
          ))}
        </nav>
      )}
      <main className="canvas-area">
        {diagram ? (
          <SchematicView
            diagram={diagram}
            styles={diagramStyles}
            selection={selection}
            onSelect={setSelection}
            onNodeMoved={onNodeMoved}
            onCellDoubleClick={onCellDoubleClick}
            onRouteChanged={onRouteChanged}
          />
        ) : (
          <div className="placeholder">
            Yosys の <code>write_json</code> 出力などのネットリストを開いてください
          </div>
        )}
        {selection && (
          <aside className="prop-panel">
            <div className="prop-title">
              {selection.kind === 'node' ? 'ノード' : 'ネット'}: <code>{selection.key}</code>
            </div>
            {selection.kind === 'node' && (
              <label className="prop-row">
                表示名
                <input
                  type="text"
                  value={selectionLabel}
                  placeholder="(インスタンス名)"
                  onChange={(e) => setSelectionLabel(e.target.value)}
                />
              </label>
            )}
            <label className="prop-row">
              色
              <input
                type="color"
                value={selectionColor || (selection.kind === 'net' ? '#2266aa' : '#ffffff')}
                onChange={(e) => setSelectionColor(e.target.value)}
              />
            </label>
            <button onClick={() => setSelectionColor(undefined)} disabled={!selectionColor}>
              色をクリア
            </button>
            {selection.kind === 'net' && (
              <button onClick={clearSelectionRoutes} disabled={!selectionHasRoutes}>
                経路をリセット
              </button>
            )}
            {selectedCell && (
              <label className="prop-row">
                シンボル
                <select
                  value={selectedCell.assigned}
                  onChange={(e) => setSelectionSymbol(e.target.value)}
                >
                  <option value="">自動</option>
                  <option value="none">箱</option>
                  {selectedCell.candidates.map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </aside>
        )}
      </main>
      {symbolEditorOpen && (
        <SymbolEditor
          symbols={symbolCtx.symbols}
          onApply={applySymbol}
          onExport={exportSymbols}
          canExport={!!symbolLibrary?.symbols?.length}
          onClose={() => setSymbolEditorOpen(false)}
        />
      )}
    </div>
  );
}
