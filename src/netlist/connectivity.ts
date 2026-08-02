/**
 * モジュール内の接続情報を、描画・レイアウト向けのエッジ集合へ展開する。
 * ビット単位の接続を (ドライバポート, シンクポート) ごとに束ねてバス 1 本のエッジにする。
 */

import { isConstantBit, type BitId, type Module } from './model';

/** エッジの端点。cell が undefined ならモジュール境界ポート */
export interface Endpoint {
  cell?: string;
  port: string;
}

export interface Edge {
  id: string;
  from: Endpoint;
  to: Endpoint;
  bits: BitId[];
  /** 代表ネット名(あれば) */
  netName?: string;
}

const endpointKey = (e: Endpoint) => (e.cell !== undefined ? `c:${e.cell}:${e.port}` : `p:${e.port}`);

/**
 * モジュールの接続をエッジ集合へ変換する。
 * ドライバ = モジュール input ポート、または セルの output ポート。
 * シンク = モジュール output ポート、または セルの input/unknown ポート。
 */
export const extractEdges = (module: Module): Edge[] => {
  const drivers = new Map<BitId, Endpoint>();
  const sinks = new Map<BitId, Endpoint[]>();

  const addDriver = (bit: BitId, ep: Endpoint) => {
    if (!drivers.has(bit)) drivers.set(bit, ep);
  };
  const addSink = (bit: BitId, ep: Endpoint) => {
    const list = sinks.get(bit);
    if (list) list.push(ep);
    else sinks.set(bit, [ep]);
  };

  for (const port of module.ports) {
    for (const bit of port.bits) {
      if (isConstantBit(bit)) continue;
      if (port.direction === 'input') addDriver(bit, { port: port.name });
      else if (port.direction === 'output') addSink(bit, { port: port.name });
      else {
        addDriver(bit, { port: port.name });
        addSink(bit, { port: port.name });
      }
    }
  }

  for (const cell of module.cells) {
    for (const port of cell.ports) {
      const ep: Endpoint = { cell: cell.name, port: port.name };
      for (const bit of port.bits) {
        if (isConstantBit(bit)) continue;
        if (port.direction === 'output') addDriver(bit, ep);
        else if (port.direction === 'input' || port.direction === 'unknown') addSink(bit, ep);
        else {
          addDriver(bit, ep);
          addSink(bit, ep);
        }
      }
    }
  }

  // ネット名引き当て用: bit -> name
  const bitNames = new Map<BitId, string>();
  for (const net of module.netNames) {
    for (const bit of net.bits) {
      if (!isConstantBit(bit) && !bitNames.has(bit)) bitNames.set(bit, net.name);
    }
  }

  // (driver, sink) ペアでビットを束ねる
  const grouped = new Map<string, Edge>();
  for (const [bit, sinkList] of sinks) {
    const driver = drivers.get(bit);
    if (!driver) continue;
    for (const sink of sinkList) {
      const dKey = endpointKey(driver);
      const sKey = endpointKey(sink);
      if (dKey === sKey) continue;
      const key = `${dKey}->${sKey}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.bits.push(bit);
        existing.netName ??= bitNames.get(bit);
      } else {
        grouped.set(key, {
          id: key,
          from: driver,
          to: sink,
          bits: [bit],
          netName: bitNames.get(bit),
        });
      }
    }
  }

  return [...grouped.values()];
};
