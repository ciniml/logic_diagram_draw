import { useCallback, useEffect, useMemo, useState } from 'react';
import './App.css';
import { createDefaultRegistry } from './netlist/registry';
import type { Netlist } from './netlist/model';
import { layoutModule, type LaidOutDiagram, type LaidOutNode } from './layout/layout';
import { SchematicView } from './components/SchematicView';
import { sampleCounterJson } from './samples/counter';
import {
  emptyStyleDoc,
  getModuleNodes,
  parseStyleDoc,
  renameModuleNodes,
  serializeStyleDoc,
  withModuleNodes,
  type StyleDoc,
} from './style/styleDoc';
import { computeCellHints, reconcileStyle } from './style/reconcile';
import { diagramToPngBlob, diagramToSvgString, downloadBlob } from './export/exportImage';

const registry = createDefaultRegistry();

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

  // ?sample 付き URL でサンプルを自動読込(動作確認・デモ用)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('sample')) {
      void loadNetlist(sampleCounterJson, 'counter.json');
    }
  }, [loadNetlist]);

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
    layoutModule(module, positions)
      .then((d) => {
        if (!cancelled) setDiagram(d);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(`layout failed: ${e.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [netlist, moduleName, styleDoc]);

  /** ドラッグ確定: 現在の全ノード座標 + 移動先をスタイル文書へ記録 */
  const onNodeMoved = useCallback(
    (key: string, x: number, y: number) => {
      const module = netlist?.modules[moduleName];
      if (!diagram || !module) return;
      // 全ノードの座標に加え、改名復旧用のヒント(種別 + 接続ネット名)も記録する
      const hints = computeCellHints(module);
      const nodes = Object.fromEntries(
        diagram.nodes.map((n) => [n.key, { x: n.x, y: n.y, hint: hints.get(n.key) }]),
      );
      nodes[key] = { ...nodes[key], x, y };
      setStyleDoc((prev) => withModuleNodes(prev, moduleName, nodes));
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
      new Blob([diagramToSvgString(diagram)], { type: 'image/svg+xml' }),
      `${baseName}.${moduleName}.svg`,
    );
  }, [diagram, baseName, moduleName]);

  const exportPng = useCallback(async () => {
    if (!diagram) return;
    try {
      downloadBlob(await diagramToPngBlob(diagram), `${baseName}.${moduleName}.png`);
    } catch (e) {
      setError(`PNG export failed: ${(e as Error).message}`);
    }
  }, [diagram, baseName, moduleName]);

  return (
    <div className="app">
      <header className="toolbar">
        <strong>logic_diagram_draw</strong>
        <button onClick={openNetlist}>ネットリストを開く</button>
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
            onNodeMoved={onNodeMoved}
            onCellDoubleClick={onCellDoubleClick}
          />
        ) : (
          <div className="placeholder">
            Yosys の <code>write_json</code> 出力などのネットリストを開いてください
          </div>
        )}
      </main>
    </div>
  );
}
