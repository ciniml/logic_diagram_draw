/**
 * シンボルエディタ(第一段): SymbolDef の JSON を編集し、ライブプレビューを
 * 確認しながらセッションのシンボルライブラリへ登録する。
 * グラフィカルな形状編集は将来の拡張とし、まず JSON + プレビューの編集ループを提供する。
 */

import { useMemo, useState } from 'react';
import { validateSymbolDef, type SymbolDef } from '../symbols/symbols';
import { SymbolShapes } from './SchematicView';

const TEMPLATE: SymbolDef = {
  id: 'my-symbol',
  width: 40,
  height: 30,
  shapes: [{ kind: 'path', d: 'M0,0 H40 V30 H0 Z' }],
  pins: [
    { name: 'A', x: 0, y: 15, side: 'west' },
    { name: 'Y', x: 40, y: 15, side: 'east' },
  ],
};

export const SymbolEditor = ({
  symbols,
  onApply,
  onExport,
  canExport,
  onClose,
}: {
  /** 参照・複製元にできる既存シンボル(組み込み + ユーザー定義) */
  symbols: Map<string, SymbolDef>;
  /** 検証済みシンボルをセッションライブラリへ登録する */
  onApply: (def: SymbolDef) => void;
  /** ユーザーライブラリを JSON でダウンロードする */
  onExport: () => void;
  canExport: boolean;
  onClose: () => void;
}) => {
  const [text, setText] = useState(() => JSON.stringify(TEMPLATE, null, 2));
  const [message, setMessage] = useState('');

  /** 現在のテキストのパース結果(不正なら null + エラー文言) */
  const parsed = useMemo((): { def: SymbolDef | null; error: string } => {
    try {
      const def = JSON.parse(text) as SymbolDef;
      validateSymbolDef(def);
      return { def, error: '' };
    } catch (e) {
      return { def: null, error: (e as Error).message };
    }
  }, [text]);

  const loadExisting = (id: string) => {
    const def = symbols.get(id);
    if (def) {
      setText(JSON.stringify(def, null, 2));
      setMessage('');
    }
  };

  const apply = () => {
    if (!parsed.def) return;
    onApply(parsed.def);
    setMessage(`シンボル "${parsed.def.id}" を登録しました`);
  };

  const PAD = 12;
  const def = parsed.def;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal symbol-editor" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <strong>シンボルエディタ</strong>
          <select defaultValue="" onChange={(e) => loadExisting(e.target.value)}>
            <option value="" disabled>
              既存から複製…
            </option>
            {[...symbols.keys()].map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <button className="close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="editor-body">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            rows={20}
          />
          <div className="preview">
            {def ? (
              <svg
                viewBox={`${-PAD} ${-PAD} ${def.width + PAD * 2} ${def.height + PAD * 2}`}
                width={Math.min(260, (def.width + PAD * 2) * 3)}
              >
                <SymbolShapes symbol={def} stroke="#333" strokeWidth={1.5} />
                {def.pins.map((p) => (
                  <g key={p.name}>
                    <circle cx={p.x} cy={p.y} r={1.8} fill="#c0392b" />
                    <text
                      x={p.side === 'east' ? p.x + 4 : p.x - 4}
                      y={p.y - 4}
                      fontSize={6}
                      textAnchor={p.side === 'east' ? 'start' : 'end'}
                      fill="#c0392b"
                    >
                      {p.name}
                    </text>
                  </g>
                ))}
              </svg>
            ) : (
              <div className="editor-error">{parsed.error}</div>
            )}
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={apply} disabled={!parsed.def}>
            ライブラリへ登録
          </button>
          <button onClick={onExport} disabled={!canExport}>
            ライブラリを書き出し
          </button>
          {message && <span className="notice">{message}</span>}
          {!parsed.def && <span className="error">{parsed.error}</span>}
        </div>
      </div>
    </div>
  );
};
