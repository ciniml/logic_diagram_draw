import { useCallback, useEffect, useMemo, useState } from 'react';
import './App.css';
import { createDefaultGenerators, createDefaultRegistry } from './netlist/registry';
import type { Netlist } from './netlist/model';
import {
  CONTAINER_HEADER,
  layoutModule,
  type LaidOutDiagram,
  type LaidOutNode,
  type Point,
} from './layout/layout';
import {
  SchematicView,
  edgeStyleKey,
  type DiagramStyles,
  type GridSettings,
  type Selection,
} from './components/SchematicView';
import { SAMPLES, sampleContent } from './samples/index';
import {
  emptyStyleDoc,
  getModuleGroups,
  getModuleNets,
  getModuleNodes,
  withModuleGroups,
  parseStyleDoc,
  renameModuleStyles,
  serializeStyleDoc,
  withModuleNodes,
  withNetStyle,
  withNodeStyle,
  type StyleDoc,
} from './style/styleDoc';
import { computeCellHints, reconcileStyle } from './style/reconcile';
import { extractHdlFromZip, isZipFileName } from './netlist/archive';
import { diagramStylesFromStyle, layoutInputsFromStyle } from './style/toDiagram';
import type { DiagramTheme } from './style/styleDoc';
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

/** 隠し file input を開いて File を選ばせる(multiple 指定で複数選択可) */
const pickFiles = (accept: string, multiple = false): Promise<File[]> =>
  new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });

const pickTextFile = async (
  accept: string,
): Promise<{ content: string; fileName: string } | null> => {
  const file = (await pickFiles(accept))[0];
  return file ? { content: await file.text(), fileName: file.name } : null;
};

export default function App() {
  const [netlist, setNetlist] = useState<Netlist | null>(null);
  /** 表示中ネットリストのファイル内容(HDL から生成した合成結果の保存用) */
  const [netlistFile, setNetlistFile] = useState<{ content: string; fileName: string } | null>(
    null,
  );
  /** 階層パス(表示中モジュールは末尾)。例: ['alu_top', 'alu'] */
  const [modulePath, setModulePath] = useState<string[]>([]);
  const [diagram, setDiagram] = useState<LaidOutDiagram | null>(null);
  const [styleDoc, setStyleDoc] = useState<StyleDoc>(emptyStyleDoc());
  const [orphans, setOrphans] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>(null);
  const [symbolLibrary, setSymbolLibrary] = useState<SymbolLibraryFile | undefined>(undefined);
  const [symbolEditorOpen, setSymbolEditorOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [grid, setGrid] = useState<GridSettings>({ show: true, snap: true, size: 10 });
  const [showNodeNames, setShowNodeNames] = useState(true);
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');

  const moduleName = modulePath[modulePath.length - 1] ?? '';
  /** 単一ノード選択のときだけそのキー */
  const singleNodeKey =
    selection?.kind === 'node' && selection.keys.length === 1 ? selection.keys[0] : null;
  const moduleNames = useMemo(() => (netlist ? Object.keys(netlist.modules) : []), [netlist]);
  const baseName = (netlist?.name ?? 'diagram').replace(/[^\w.-]/g, '_');

  const loadNetlist = useCallback(async (content: string, fileName?: string) => {
    try {
      const nl = await registry.import({ content, fileName });
      setNetlistFile({ content, fileName: fileName ?? 'netlist.json' });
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

  /**
   * HDL を開き、ジェネレータ(Yosys WASM 等)でネットリストを生成して読み込む。
   * 複数ファイルのデザインは Ctrl/Shift クリックでまとめて選択するか、
   * .v/.sv を含む zip を選ぶ(トップは Yosys の hierarchy -auto-top が推定)。
   */
  const openHdl = useCallback(async () => {
    const accept =
      generators.acceptExtensions().map((ext) => `.${ext}`).join(',') + ',.zip';
    const files = await pickFiles(accept, true);
    if (files.length === 0) return;
    let picked: { content: string; fileName: string }[];
    try {
      picked = (
        await Promise.all(
          files.map(async (f) =>
            isZipFileName(f.name)
              ? extractHdlFromZip(new Uint8Array(await f.arrayBuffer()))
              : [{ content: await f.text(), fileName: f.name }],
          ),
        )
      ).flat();
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    setError('');
    setNotice('ネットリストを生成中…(初回は WASM の読込に時間がかかります)');
    try {
      const result = await generators.generate({
        fileName: picked[0].fileName,
        content: picked[0].content,
        extraFiles: picked.slice(1),
      });
      await loadNetlist(result.content, result.fileName);
      const names = picked.map((p) => p.fileName).join(', ');
      setNotice(`${names} からネットリストを生成しました`);
    } catch (e) {
      setNotice('');
      setError((e as Error).message.slice(0, 300));
    }
  }, [loadNetlist]);

  const loadSample = useCallback(
    (id: string) => {
      const sample = sampleContent(id);
      if (sample) void loadNetlist(sample.content, sample.fileName);
    },
    [loadNetlist],
  );

  // ?sample(=ID 省略時は counter)付き URL でサンプルを自動読込(動作確認・デモ用)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('sample')) loadSample(params.get('sample') || 'counter');
  }, [loadSample]);

  const layoutInputs = useMemo(() => layoutInputsFromStyle(styleDoc, moduleName), [styleDoc, moduleName]);

  const symbolCtx = useMemo(
    () => createSymbolContext(symbolLibrary, layoutInputs.symbolOverrides),
    [symbolLibrary, layoutInputs],
  );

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
      setStyleDoc((prev) => renameModuleStyles(prev, moduleName, recovered));
      setNotice(`改名セルの配置を ${recovered.length} 件復旧しました`);
      return;
    }
    setOrphans(orphans);
    const { expandedKeys, portPositions, orientations } = layoutInputs;
    let cancelled = false;
    layoutModule(
      module,
      positions,
      symbolCtx,
      netlist ? { modules: netlist.modules, expandedKeys, portPositions } : undefined,
      false,
      orientations,
      grid.snap ? grid.size : undefined,
    )
      .then((d) => {
        if (!cancelled) setDiagram(d);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(`layout failed: ${e.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [netlist, moduleName, styleDoc, symbolCtx, layoutInputs, grid.snap, grid.size]);

  const diagramStyles = useMemo<DiagramStyles>(
    () => diagramStylesFromStyle(styleDoc, moduleName, { hideNodeLabels: !showNodeNames }),
    [styleDoc, moduleName, showNodeNames],
  );

  const selectionColor =
    singleNodeKey !== null
      ? (diagramStyles.nodeColors?.[singleNodeKey] ?? '')
      : selection?.kind === 'net'
        ? (diagramStyles.netColors?.[selection.key] ?? '')
        : '';

  const setSelectionColor = useCallback(
    (color: string | undefined) => {
      if (!selection) return;
      setStyleDoc((prev) => {
        if (selection.kind === 'net') {
          return withNetStyle(prev, moduleName, selection.key, { color });
        }
        let doc = prev;
        for (const key of selection.keys) doc = withNodeStyle(doc, moduleName, key, { color });
        return doc;
      });
    },
    [selection, moduleName],
  );

  const selectionLabel =
    singleNodeKey !== null ? (diagramStyles.nodeLabels?.[singleNodeKey] ?? '') : '';

  const setSelectionLabel = useCallback(
    (label: string) => {
      if (singleNodeKey === null) return;
      setStyleDoc((prev) =>
        withNodeStyle(prev, moduleName, singleNodeKey, { label: label || undefined }),
      );
    },
    [singleNodeKey, moduleName],
  );

  /** ラベル位置の確定(null で既定位置へリセット) */
  const onLabelMoved = useCallback(
    (key: string, offset: Point | null) => {
      setStyleDoc((prev) =>
        withNodeStyle(prev, moduleName, key, { labelOffset: offset ?? undefined }),
      );
    },
    [moduleName],
  );

  /** 選択中ノードのうち 1 つでも名前非表示なら true */
  const selectionLabelHidden =
    selection?.kind === 'node' &&
    selection.keys.some(
      (key) => getModuleNodes(styleDoc, moduleName)?.[key]?.hideLabel ?? false,
    );

  const setSelectionLabelHidden = useCallback(
    (hidden: boolean) => {
      if (selection?.kind !== 'node') return;
      setStyleDoc((prev) => {
        let doc = prev;
        for (const key of selection.keys) {
          doc = withNodeStyle(doc, moduleName, key, { hideLabel: hidden || undefined });
        }
        return doc;
      });
    },
    [selection, moduleName],
  );

  /** コンテナポート名ラベル位置の確定(null で既定位置へリセット) */
  const onPortLabelMoved = useCallback(
    (key: string, portName: string, offset: Point | null) => {
      setStyleDoc((prev) => {
        const offsets = { ...getModuleNodes(prev, moduleName)?.[key]?.portLabelOffsets };
        if (offset) offsets[portName] = offset;
        else delete offsets[portName];
        return withNodeStyle(prev, moduleName, key, {
          portLabelOffsets: Object.keys(offsets).length > 0 ? offsets : undefined,
        });
      });
    },
    [moduleName],
  );

  /** コンテナ境界ポート位置の確定(null で自動位置へリセット) */
  const onPortMoved = useCallback(
    (key: string, portName: string, y: number | null) => {
      setStyleDoc((prev) => {
        const positions = { ...getModuleNodes(prev, moduleName)?.[key]?.portPositions };
        if (y !== null) positions[portName] = y;
        else delete positions[portName];
        return withNodeStyle(prev, moduleName, key, {
          portPositions: Object.keys(positions).length > 0 ? positions : undefined,
        });
      });
    },
    [moduleName],
  );

  /** ビット幅数字位置の確定(null で既定位置へリセット) */
  const onWidthLabelMoved = useCallback(
    (netKey: string, routeKey: string, offset: Point | null) => {
      setStyleDoc((prev) => {
        const widthLabels = { ...getModuleNets(prev, moduleName)?.[netKey]?.widthLabels };
        if (offset) widthLabels[routeKey] = offset;
        else delete widthLabels[routeKey];
        return withNetStyle(prev, moduleName, netKey, {
          widthLabels: Object.keys(widthLabels).length > 0 ? widthLabels : undefined,
        });
      });
    },
    [moduleName],
  );

  /** バス斜線マークの調整確定 */
  const onBusMarkChanged = useCallback(
    (netKey: string, routeKey: string, mark: { d?: number; flip?: boolean }) => {
      setStyleDoc((prev) => {
        const busMarks = { ...getModuleNets(prev, moduleName)?.[netKey]?.busMarks };
        if (mark.d === undefined && !mark.flip) delete busMarks[routeKey];
        else busMarks[routeKey] = mark;
        return withNetStyle(prev, moduleName, netKey, {
          busMarks: Object.keys(busMarks).length > 0 ? busMarks : undefined,
        });
      });
    },
    [moduleName],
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

  /** 移動・整列の確定: 現在の全ノード座標 + 移動先をスタイル文書へ記録 */
  const onNodesMoved = useCallback(
    (moves: { key: string; x: number; y: number }[]) => {
      const module = netlist?.modules[moduleName];
      if (!diagram || !module) return;
      // 全ノードの座標に加え、改名復旧用のヒント(種別 + 接続ネット名)も記録する
      const hints = computeCellHints(module);
      // 展開コンテナの内部ノード(key = "親/子")はコンテナ相対座標で保存する
      const containerPos = new Map(
        diagram.nodes.filter((n) => n.expanded).map((n) => [n.key, { x: n.x, y: n.y }]),
      );
      const toStored = (key: string, x: number, y: number) => {
        const slash = key.indexOf('/');
        if (slash < 0) return { x, y };
        const parent = containerPos.get(key.slice(0, slash));
        // 子図の座標原点はコンテナ左上ではなくタイトル帯の直下
        return parent ? { x: x - parent.x, y: y - parent.y - CONTAINER_HEADER } : { x, y };
      };
      setStyleDoc((prev) => {
        const prevNodes = getModuleNodes(prev, moduleName) ?? {};
        const nodes = Object.fromEntries(
          diagram.nodes.map((n) => [
            n.key,
            { ...prevNodes[n.key], ...toStored(n.key, n.x, n.y), hint: hints.get(n.key) },
          ]),
        );
        for (const m of moves) nodes[m.key] = { ...nodes[m.key], ...toStored(m.key, m.x, m.y) };
        return withModuleNodes(prev, moduleName, nodes);
      });
    },
    [diagram, netlist, moduleName],
  );

  /** 複数選択ノードの整列・等間隔配置 */
  const alignSelection = useCallback(
    (op: 'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY' | 'distH' | 'distV') => {
      if (!diagram || selection?.kind !== 'node' || selection.keys.length < 2) return;
      const nodes = diagram.nodes.filter((n) => selection.keys.includes(n.key));
      if (nodes.length < 2) return;
      let moves: { key: string; x: number; y: number }[] = [];
      if (op === 'left') {
        const x = Math.min(...nodes.map((n) => n.x));
        moves = nodes.map((n) => ({ key: n.key, x, y: n.y }));
      } else if (op === 'right') {
        const r = Math.max(...nodes.map((n) => n.x + n.width));
        moves = nodes.map((n) => ({ key: n.key, x: r - n.width, y: n.y }));
      } else if (op === 'top') {
        const y = Math.min(...nodes.map((n) => n.y));
        moves = nodes.map((n) => ({ key: n.key, x: n.x, y }));
      } else if (op === 'bottom') {
        const b = Math.max(...nodes.map((n) => n.y + n.height));
        moves = nodes.map((n) => ({ key: n.key, x: n.x, y: b - n.height }));
      } else if (op === 'centerX') {
        const cx = nodes.reduce((a, n) => a + n.x + n.width / 2, 0) / nodes.length;
        moves = nodes.map((n) => ({ key: n.key, x: cx - n.width / 2, y: n.y }));
      } else if (op === 'centerY') {
        const cy = nodes.reduce((a, n) => a + n.y + n.height / 2, 0) / nodes.length;
        moves = nodes.map((n) => ({ key: n.key, x: n.x, y: cy - n.height / 2 }));
      } else if (op === 'distH' || op === 'distV') {
        if (nodes.length < 3) return;
        const axis = op === 'distH' ? 'x' : 'y';
        const size = op === 'distH' ? 'width' : 'height';
        const sorted = [...nodes].sort(
          (a, b) => a[axis] + a[size] / 2 - (b[axis] + b[size] / 2),
        );
        const first = sorted[0][axis] + sorted[0][size] / 2;
        const last = sorted[sorted.length - 1][axis] + sorted[sorted.length - 1][size] / 2;
        const step = (last - first) / (sorted.length - 1);
        moves = sorted.map((n, i) => ({
          key: n.key,
          x: axis === 'x' ? first + step * i - n.width / 2 : n.x,
          y: axis === 'y' ? first + step * i - n.height / 2 : n.y,
        }));
      }
      onNodesMoved(moves);
    },
    [diagram, selection, onNodesMoved],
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
    if (singleNodeKey === null) return null;
    const cell = netlist?.modules[moduleName]?.cells.find((c) => c.name === singleNodeKey);
    if (!cell) return null;
    const portNames = cell.ports.map((p) => p.name);
    const candidates = [...symbolCtx.symbols.values()]
      .filter((def) => pinsMatch(def, portNames))
      .map((def) => def.id);
    const assigned = getModuleNodes(styleDoc, moduleName)?.[singleNodeKey]?.symbol ?? '';
    return { cell, candidates, assigned };
  }, [singleNodeKey, netlist, moduleName, symbolCtx, styleDoc]);

  /** 選択中ネットのビット幅(表示中エッジから引く) */
  const selectionNetWidth = useMemo(() => {
    if (selection?.kind !== 'net' || !diagram) return null;
    const edge = diagram.edges.find((e) => !e.stub && edgeStyleKey(e) === selection.key);
    return edge?.bitWidth ?? null;
  }, [selection, diagram]);

  /** 単一ノード選択時のポート一覧(名前・方向・ビット幅) */
  const selectionPorts = useMemo(() => {
    if (singleNodeKey === null) return null;
    const module = netlist?.modules[moduleName];
    if (!module) return null;
    if (singleNodeKey.startsWith('port:')) {
      const p = module.ports.find((mp) => `port:${mp.name}` === singleNodeKey);
      return p ? [{ name: p.name, direction: p.direction, width: p.bits.length }] : null;
    }
    const cell = module.cells.find((c) => c.name === singleNodeKey);
    if (!cell) return null;
    return cell.ports.map((p) => ({ name: p.name, direction: p.direction, width: p.bits.length }));
  }, [singleNodeKey, netlist, moduleName]);

  const setSelectionSymbol = useCallback(
    (symbolId: string) => {
      if (singleNodeKey === null) return;
      setStyleDoc((prev) =>
        withNodeStyle(prev, moduleName, singleNodeKey, {
          symbol: symbolId === '' ? undefined : symbolId,
        }),
      );
    },
    [singleNodeKey, moduleName],
  );

  /** 選択が既存グループと完全一致するならその ID */
  const selectionGroupId = useMemo(() => {
    if (selection?.kind !== 'node') return null;
    const sel = new Set(selection.keys);
    for (const [gid, g] of Object.entries(getModuleGroups(styleDoc, moduleName) ?? {})) {
      if (g.nodes.length === sel.size && g.nodes.every((k) => sel.has(k))) return gid;
    }
    return null;
  }, [selection, styleDoc, moduleName]);

  const groupSelection = useCallback(() => {
    if (selection?.kind !== 'node' || selection.keys.length < 2) return;
    setStyleDoc((prev) => {
      const groups = { ...getModuleGroups(prev, moduleName) };
      let n = 1;
      while (`group${n}` in groups) n++;
      groups[`group${n}`] = { nodes: [...selection.keys] };
      return withModuleGroups(prev, moduleName, groups);
    });
  }, [selection, moduleName]);

  const ungroupSelection = useCallback(() => {
    if (!selectionGroupId) return;
    setStyleDoc((prev) => {
      const groups = { ...getModuleGroups(prev, moduleName) };
      delete groups[selectionGroupId];
      return withModuleGroups(prev, moduleName, Object.keys(groups).length ? groups : undefined);
    });
  }, [selectionGroupId, moduleName]);

  /** 選択セルが下位モジュールなら展開トグルの対象 */
  const expandableCell = useMemo(() => {
    if (singleNodeKey === null || !netlist) return null;
    const cell = netlist.modules[moduleName]?.cells.find((c) => c.name === singleNodeKey);
    return cell && netlist.modules[cell.type] ? cell : null;
  }, [singleNodeKey, netlist, moduleName]);

  const selectionExpanded =
    singleNodeKey !== null &&
    (getModuleNodes(styleDoc, moduleName)?.[singleNodeKey]?.expanded ?? false);

  const setSelectionExpanded = useCallback(
    (expanded: boolean) => {
      if (singleNodeKey === null) return;
      setStyleDoc((prev) =>
        withNodeStyle(prev, moduleName, singleNodeKey, { expanded: expanded || undefined }),
      );
    },
    [singleNodeKey, moduleName],
  );

  /** 保存座標と手動配線経路をクリアして自動配置へ戻す(色や表示名などは維持) */
  const resetLayout = useCallback(() => {
    if (!window.confirm('現在のモジュールの配置と手動配線経路をリセットして自動配置に戻します。よろしいですか?')) {
      return;
    }
    setStyleDoc((prev) => {
      const mod = prev.modules[moduleName];
      if (!mod) return prev;
      const nodes: typeof mod.nodes = {};
      for (const [key, style] of Object.entries(mod.nodes)) {
        const { x: _x, y: _y, ...rest } = style;
        if (Object.keys(rest).length > 0) nodes[key] = rest;
      }
      const nets: NonNullable<typeof mod.nets> = {};
      for (const [key, net] of Object.entries(mod.nets ?? {})) {
        const { routes: _routes, ...rest } = net;
        if (Object.keys(rest).length > 0) nets[key] = rest;
      }
      return {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleName]: {
            ...mod,
            nodes,
            nets: Object.keys(nets).length > 0 ? nets : undefined,
          },
        },
      };
    });
    setNotice('自動配置に戻しました');
  }, [moduleName]);

  const selectionOrient =
    (singleNodeKey !== null
      ? getModuleNodes(styleDoc, moduleName)?.[singleNodeKey]?.orient
      : undefined) ?? {};

  const rotateSelection = useCallback(() => {
    if (singleNodeKey === null) return;
    setStyleDoc((prev) => {
      const cur = getModuleNodes(prev, moduleName)?.[singleNodeKey]?.orient ?? {};
      const r = ((((cur.r ?? 0) + 90) % 360) as 0 | 90 | 180 | 270);
      const orient = { ...cur, r: r === 0 ? undefined : r };
      return withNodeStyle(prev, moduleName, singleNodeKey, {
        orient: orient.r || orient.fx ? orient : undefined,
      });
    });
  }, [singleNodeKey, moduleName]);

  const flipSelection = useCallback(() => {
    if (singleNodeKey === null) return;
    setStyleDoc((prev) => {
      const cur = getModuleNodes(prev, moduleName)?.[singleNodeKey]?.orient ?? {};
      const orient = { ...cur, fx: cur.fx ? undefined : true };
      return withNodeStyle(prev, moduleName, singleNodeKey, {
        orient: orient.r || orient.fx ? orient : undefined,
      });
    });
  }, [singleNodeKey, moduleName]);

  const setTheme = useCallback((patch: Partial<DiagramTheme>) => {
    setStyleDoc((prev) => {
      const theme = { ...prev.theme, ...patch };
      for (const [k, v] of Object.entries(theme)) {
        if (v === undefined || v === '') delete theme[k as keyof DiagramTheme];
      }
      return { ...prev, theme: Object.keys(theme).length > 0 ? theme : undefined };
    });
  }, []);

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
        <select
          value=""
          onChange={(e) => {
            loadSample(e.target.value);
            e.target.value = '';
          }}
        >
          <option value="" disabled>
            サンプル読込…
          </option>
          {SAMPLES.map((sample) => (
            <option key={sample.id} value={sample.id}>
              {sample.label}
            </option>
          ))}
        </select>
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
            <button onClick={resetLayout}>自動配置</button>
            <button
              onClick={() => {
                if (!netlistFile) return;
                downloadBlob(
                  new Blob([netlistFile.content], { type: 'application/json' }),
                  netlistFile.fileName,
                );
              }}
              title="表示中のネットリスト(HDL から生成した合成結果)を JSON で保存"
            >
              ネットリスト保存
            </button>
            <button onClick={saveStyle}>スタイル保存</button>
            <button onClick={loadStyle}>スタイル読込</button>
            <button onClick={loadSymbols}>シンボル読込</button>
            <button onClick={() => setSymbolEditorOpen(true)}>シンボル編集</button>
            <button onClick={() => setThemeOpen((v) => !v)}>テーマ</button>
            <span className="separator" />
            <button onClick={exportSvg} disabled={!diagram}>
              SVG
            </button>
            <button onClick={exportPng} disabled={!diagram}>
              PNG
            </button>
          </>
        )}
        <span className="separator" />
        <label className="grid-control">
          <input
            type="checkbox"
            checked={showNodeNames}
            onChange={(e) => setShowNodeNames(e.target.checked)}
          />
          ノード名
        </label>
        <label className="grid-control">
          <input
            type="checkbox"
            checked={grid.show}
            onChange={(e) => setGrid((g) => ({ ...g, show: e.target.checked }))}
          />
          グリッド
        </label>
        <label className="grid-control">
          <input
            type="checkbox"
            checked={grid.snap}
            onChange={(e) => setGrid((g) => ({ ...g, snap: e.target.checked }))}
          />
          スナップ
        </label>
        <select
          value={grid.size}
          onChange={(e) => setGrid((g) => ({ ...g, size: Number(e.target.value) }))}
        >
          {[5, 10, 20].map((n) => (
            <option key={n} value={n}>
              {n}px
            </option>
          ))}
        </select>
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
        {__REPO_URL__ && (
          <a className="repo-link" href={__REPO_URL__} target="_blank" rel="noreferrer">
            GitHub
          </a>
        )}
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
        {themeOpen && netlist && (
          <aside className="theme-panel">
            <div className="prop-title">
              <strong>テーマ(全体スタイル)</strong>
            </div>
            <label className="prop-row">
              ノード線色
              <input
                type="color"
                value={styleDoc.theme?.nodeStrokeColor ?? '#333333'}
                onChange={(e) => setTheme({ nodeStrokeColor: e.target.value })}
              />
            </label>
            <label className="prop-row">
              ノード塗り
              <input
                type="color"
                value={styleDoc.theme?.nodeFillColor ?? '#ffffff'}
                onChange={(e) => setTheme({ nodeFillColor: e.target.value })}
              />
            </label>
            <label className="prop-row">
              ノード線の太さ
              <input
                type="number"
                min={0.5}
                max={6}
                step={0.5}
                value={styleDoc.theme?.nodeStrokeWidth ?? 1.5}
                onChange={(e) => setTheme({ nodeStrokeWidth: Number(e.target.value) || undefined })}
              />
            </label>
            <label className="prop-row">
              入力ポート塗り
              <input
                type="color"
                value={styleDoc.theme?.portInFillColor ?? '#e8f1fb'}
                onChange={(e) => setTheme({ portInFillColor: e.target.value })}
              />
            </label>
            <label className="prop-row">
              出力ポート塗り
              <input
                type="color"
                value={styleDoc.theme?.portOutFillColor ?? '#fbeee8'}
                onChange={(e) => setTheme({ portOutFillColor: e.target.value })}
              />
            </label>
            <label className="prop-row">
              エッジ色
              <input
                type="color"
                value={styleDoc.theme?.edgeColor ?? '#2266aa'}
                onChange={(e) => setTheme({ edgeColor: e.target.value })}
              />
            </label>
            <label className="prop-row">
              エッジの太さ
              <input
                type="number"
                min={0.5}
                max={6}
                step={0.1}
                value={styleDoc.theme?.edgeWidth ?? 1.2}
                onChange={(e) => setTheme({ edgeWidth: Number(e.target.value) || undefined })}
              />
            </label>
            <button
              onClick={() => setStyleDoc((prev) => ({ ...prev, theme: undefined }))}
              disabled={!styleDoc.theme}
            >
              既定に戻す
            </button>
          </aside>
        )}
        {diagram ? (
          <SchematicView
            diagram={diagram}
            styles={diagramStyles}
            selection={selection}
            onSelect={setSelection}
            grid={grid}
            onNodesMoved={onNodesMoved}
            onCellDoubleClick={onCellDoubleClick}
            onRouteChanged={onRouteChanged}
            onLabelMoved={onLabelMoved}
            onPortLabelMoved={onPortLabelMoved}
            onPortMoved={onPortMoved}
            onWidthLabelMoved={onWidthLabelMoved}
            onBusMarkChanged={onBusMarkChanged}
          />
        ) : (
          <div className="placeholder">
            Yosys の <code>write_json</code> 出力などのネットリストを開いてください
          </div>
        )}
        {selection && (
          <aside className="prop-panel">
            <div className="prop-title">
              {selection.kind === 'net' ? (
                <>
                  ネット: <code>{selection.key}</code>
                </>
              ) : selection.keys.length === 1 ? (
                <>
                  ノード: <code>{selection.keys[0]}</code>
                </>
              ) : (
                <>ノード {selection.keys.length} 個を選択中</>
              )}
            </div>
            {selection.kind === 'net' && selectionNetWidth !== null && (
              <div className="prop-row">
                ビット幅
                <code>{selectionNetWidth}</code>
              </div>
            )}
            {selectionPorts && selectionPorts.length > 0 && (
              <div className="prop-row port-list">
                ポート
                <span>
                  {selectionPorts.map((p) => (
                    <small key={p.name}>
                      {p.direction === 'output' ? '▸' : p.direction === 'input' ? '▪' : '?'}{' '}
                      {p.name}
                      <b>[{p.width}]</b>
                    </small>
                  ))}
                </span>
              </div>
            )}
            {selection.kind === 'node' && selection.keys.length >= 2 && (
              <div className="align-grid">
                <button onClick={() => alignSelection('left')}>左揃え</button>
                <button onClick={() => alignSelection('centerX')}>左右中央</button>
                <button onClick={() => alignSelection('right')}>右揃え</button>
                <button onClick={() => alignSelection('top')}>上揃え</button>
                <button onClick={() => alignSelection('centerY')}>上下中央</button>
                <button onClick={() => alignSelection('bottom')}>下揃え</button>
                <button onClick={() => alignSelection('distH')} disabled={selection.keys.length < 3}>
                  水平等間隔
                </button>
                <button onClick={() => alignSelection('distV')} disabled={selection.keys.length < 3}>
                  垂直等間隔
                </button>
              </div>
            )}
            {selection.kind === 'node' && selection.keys.length >= 2 && (
              <button onClick={selectionGroupId ? ungroupSelection : groupSelection}>
                {selectionGroupId ? 'グループ解除' : 'グループ化'}
              </button>
            )}
            {selection.kind === 'node' && (
              <label className="prop-row">
                名前を表示
                <input
                  type="checkbox"
                  checked={!selectionLabelHidden}
                  onChange={(e) => setSelectionLabelHidden(!e.target.checked)}
                />
              </label>
            )}
            {singleNodeKey !== null && (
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
            {singleNodeKey !== null && !selectionExpanded && (
              <div className="prop-row">
                向き
                <span>
                  <button onClick={rotateSelection}>⟳90°</button>{' '}
                  <button onClick={flipSelection}>反転</button>{' '}
                  <small>
                    {selectionOrient.r ?? 0}°{selectionOrient.fx ? ' / 反転' : ''}
                  </small>
                </span>
              </div>
            )}
            {expandableCell && (
              <label className="prop-row">
                内部を展開表示
                <input
                  type="checkbox"
                  checked={selectionExpanded}
                  onChange={(e) => setSelectionExpanded(e.target.checked)}
                />
              </label>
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
