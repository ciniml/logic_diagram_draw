/**
 * 障害物回避つきの直交配線ルータ。
 *
 * ELK の配置結果をユーザー座標へ戻した後など、ELK の経路が使えなくなった
 * エッジを引き直すために使う。ノード矩形(とノード名ラベル)を障害物とし、
 * 非一様グリッド上の A* で「長さ + 曲がり + 他ネットとの重なり」の
 * コストが最小の直交経路を求める。ピンからは辺の向きへ短いスタブで
 * 出入りし、ノード内部を通らないようにする。
 *
 * 純関数的なデータ入出力のみ(DOM・ELK 非依存)。
 */

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Side = 'west' | 'east' | 'north' | 'south';

export interface RouteEnd {
  /** ピンの絶対座標 */
  p: Pt;
  /** ピンが向いている辺(この向きへ出る/この向きから入る) */
  side: Side;
  /** ピンの属するノード矩形(スタブをこの外まで伸ばす) */
  node?: Rect;
}

export interface RouteRequest {
  from: RouteEnd;
  to: RouteEnd;
  /** ネット識別子(同一ネットの重なりは許容・推奨する) */
  net: string;
}

/** グリッド間隔 */
const STEP = 10;
/** スタブ長(ノード外縁からの距離) */
const STUB = 10;
/** 障害物の膨張量(グリッド線がノード外縁に載らないように) */
const INFLATE = 4;
const BEND_COST = 30;
/** 他ネットの配線と同じ線上を走るときの単位長あたりの追加コスト */
const OVERLAP_COST = 4;
/** 同一ネットの配線上を走るときの単位長コスト係数(経路共有を促す) */
const SHARE_FACTOR = 0.3;
/** 他ネットの配線と交差するときの追加コスト */
const CROSS_COST = 12;
/** 障害物を通らざるを得ないときの 1 ステップあたりのコスト */
const SOFT_BLOCK_COST = 1000;
/** 探索窓の余白(始点・終点の外接矩形をこれだけ広げる) */
const WINDOW_PAD = 200;

const DIRS: Pt[] = [
  { x: 1, y: 0 }, // 0: east
  { x: 0, y: 1 }, // 1: south
  { x: -1, y: 0 }, // 2: west
  { x: 0, y: -1 }, // 3: north
];
const dirOfSide = (s: Side): number => ({ east: 0, south: 1, west: 2, north: 3 })[s];

/** スタブ先端(ピンから辺の向きへ、ノード外縁 + STUB まで) */
export const stubEnd = (e: RouteEnd): Pt => {
  const n = e.node;
  switch (e.side) {
    case 'east':
      return { x: (n ? n.x + n.width : e.p.x) + STUB, y: e.p.y };
    case 'west':
      return { x: (n ? n.x : e.p.x) - STUB, y: e.p.y };
    case 'south':
      return { x: e.p.x, y: (n ? n.y + n.height : e.p.y) + STUB };
    case 'north':
      return { x: e.p.x, y: (n ? n.y : e.p.y) - STUB };
  }
};

/** 最小ヒープ(優先度付きキュー) */
class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() {
    return this.keys.length;
  }
  push(key: number, val: number) {
    const k = this.keys;
    const v = this.vals;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const k = this.keys;
    const v = this.vals;
    const top = v[0];
    const lastK = k.pop()!;
    const lastV = v.pop()!;
    if (k.length > 0) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lastK) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = lastK;
      v[i] = lastV;
    }
    return top;
  }
}

const sortedUnique = (vals: number[]): number[] => {
  const s = [...vals].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) if (out.length === 0 || v - out[out.length - 1] > 0.5) out.push(v);
  return out;
};

const indexOf = (arr: number[], v: number): number => {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (Math.abs(arr[m] - v) <= 0.5) return m;
    if (arr[m] < v) lo = m + 1;
    else hi = m - 1;
  }
  return -1;
};

/** 折れ線から同一直線上の中間点を除く */
export const simplify = (pts: Pt[]): Pt[] => {
  const out: Pt[] = [];
  for (const p of pts) {
    if (out.length > 0) {
      const q = out[out.length - 1];
      if (Math.abs(q.x - p.x) < 0.5 && Math.abs(q.y - p.y) < 0.5) continue;
    }
    if (out.length >= 2) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const col =
        (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - p.x) < 0.5) ||
        (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - p.y) < 0.5);
      if (col) out.pop();
    }
    out.push(p);
  }
  return out;
};

export class OrthoRouter {
  private xs: number[];
  private ys: number[];
  private nx: number;
  private ny: number;
  private blocked: Uint8Array;
  /** 単位辺の占有: キー = 辺番号、値 = ネット識別子の集合 */
  private hOcc = new Map<number, Map<string, number>>();
  private vOcc = new Map<number, Map<string, number>>();

  /**
   * @param obstacles 障害物矩形(ノード・ラベル)
   * @param requests 予定している配線要求(スタブ先端をグリッドへ加えるため)
   */
  constructor(obstacles: Rect[], requests: RouteRequest[]) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const extraX: number[] = [];
    const extraY: number[] = [];
    const grow = (x: number, y: number) => {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    };
    for (const r of obstacles) {
      grow(r.x, r.y);
      grow(r.x + r.width, r.y + r.height);
    }
    for (const q of requests) {
      for (const e of [q.from, q.to]) {
        const s = stubEnd(e);
        grow(s.x, s.y);
        extraX.push(s.x);
        extraY.push(s.y);
      }
    }
    if (!Number.isFinite(minX)) {
      minX = minY = 0;
      maxX = maxY = 0;
    }
    // 外周を回り込めるよう余白を取る
    const pad = 4 * STEP;
    const gx: number[] = [];
    const gy: number[] = [];
    for (let x = Math.floor((minX - pad) / STEP) * STEP; x <= maxX + pad; x += STEP) gx.push(x);
    for (let y = Math.floor((minY - pad) / STEP) * STEP; y <= maxY + pad; y += STEP) gy.push(y);
    this.xs = sortedUnique([...gx, ...extraX]);
    this.ys = sortedUnique([...gy, ...extraY]);
    this.nx = this.xs.length;
    this.ny = this.ys.length;
    this.blocked = new Uint8Array(this.nx * this.ny);
    for (const r of obstacles) {
      const x0 = r.x - INFLATE;
      const x1 = r.x + r.width + INFLATE;
      const y0 = r.y - INFLATE;
      const y1 = r.y + r.height + INFLATE;
      for (let j = 0; j < this.ny; j++) {
        const y = this.ys[j];
        if (y <= y0 || y >= y1) continue;
        for (let i = 0; i < this.nx; i++) {
          const x = this.xs[i];
          if (x > x0 && x < x1) this.blocked[j * this.nx + i] = 1;
        }
      }
    }
  }

  /** 既存の配線を占有として登録する(グリッド線から 3px 以内の線分のみ) */
  addOccupied(pts: Pt[], net: string, sign: 1 | -1 = 1) {
    const near = (arr: number[], v: number) => {
      let best = -1;
      let bd = 3.01;
      for (let k = 0; k < arr.length; k++) {
        const d = Math.abs(arr[k] - v);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      return best;
    };
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      if (Math.abs(a.y - b.y) < 0.5) {
        const j = near(this.ys, a.y);
        if (j < 0) continue;
        const lo = Math.min(a.x, b.x);
        const hi = Math.max(a.x, b.x);
        for (let i = 0; i + 1 < this.nx; i++) {
          if (this.xs[i] >= lo - 0.5 && this.xs[i + 1] <= hi + 0.5) {
            this.mark(this.hOcc, j * this.nx + i, net, sign);
          }
        }
      } else if (Math.abs(a.x - b.x) < 0.5) {
        const i = near(this.xs, a.x);
        if (i < 0) continue;
        const lo = Math.min(a.y, b.y);
        const hi = Math.max(a.y, b.y);
        for (let j = 0; j + 1 < this.ny; j++) {
          if (this.ys[j] >= lo - 0.5 && this.ys[j + 1] <= hi + 0.5) {
            this.mark(this.vOcc, j * this.nx + i, net, sign);
          }
        }
      }
    }
  }

  private mark(m: Map<number, Map<string, number>>, key: number, net: string, sign: 1 | -1) {
    let s = m.get(key);
    if (!s) m.set(key, (s = new Map()));
    const c = (s.get(net) ?? 0) + sign;
    if (c > 0) s.set(net, c);
    else s.delete(net);
  }

  /** 占有の登録を取り消す */
  removeOccupied(pts: Pt[], net: string) {
    this.addOccupied(pts, net, -1);
  }

  /** 単位辺の通過コスト係数(他ネット重なり・同一ネット共有) */
  private edgeFactor(m: Map<number, Map<string, number>>, key: number, net: string): number {
    const s = m.get(key);
    if (!s || s.size === 0) return 1;
    for (const n of s.keys()) if (n !== net) return 1 + OVERLAP_COST;
    return SHARE_FACTOR;
  }

  /** 点 (i,j) を、進行方向と直交する他ネットの配線が通っているか */
  private crosses(i: number, j: number, horizontal: boolean, net: string): boolean {
    const { nx, ny } = this;
    const other = (m: Map<number, Map<string, number>>, key: number) => {
      const s = m.get(key);
      if (!s) return false;
      for (const n of s.keys()) if (n !== net) return true;
      return false;
    };
    if (horizontal) {
      // 縦の単位辺 (i, j-1)-(i, j) と (i, j)-(i, j+1) の両方が他ネット = 貫く縦線
      return j > 0 && j + 1 < ny && other(this.vOcc, (j - 1) * nx + i) && other(this.vOcc, j * nx + i);
    }
    return i > 0 && i + 1 < nx && other(this.hOcc, j * nx + i - 1) && other(this.hOcc, j * nx + i);
  }

  /**
   * 1 本の経路を求める。見つからなければ null。
   * 成功した経路は占有として登録され、以降の経路はそれを避ける。
   */
  route(req: RouteRequest): Pt[] | null {
    return this.search(req)?.path ?? null;
  }

  /**
   * 複数の経路をまとめて求める。貪欲に引いた後、各経路を外して引き直す
   * (rip-up and reroute)ことで、先に引いた経路が後の経路を塞ぐ偏りを減らす。
   * 要求が少なければ複数の引き順を試し、総コスト最小の結果を採る。
   * 戻り値は要求と同じ順の経路(見つからなければ null)。
   * 呼び出し前に登録されていた占有(既存配線)は保持される。
   */
  routeAll(reqs: RouteRequest[]): (Pt[] | null)[] {
    const span = (r: RouteRequest) =>
      Math.abs(r.from.p.x - r.to.p.x) + Math.abs(r.from.p.y - r.to.p.y);
    const idx = reqs.map((_, k) => k);
    const orders: number[][] = [[...idx].sort((a, b) => span(reqs[a]) - span(reqs[b]))];
    if (reqs.length <= 16) {
      orders.push([...idx].sort((a, b) => span(reqs[b]) - span(reqs[a])));
      orders.push([...idx].sort((a, b) => reqs[a].to.p.y - reqs[b].to.p.y));
      orders.push([...idx].sort((a, b) => reqs[b].to.p.y - reqs[a].to.p.y));
    }
    const passes = reqs.length <= 40 ? 3 : reqs.length <= 150 ? 1 : 0;
    let best: { total: number; paths: (Pt[] | null)[] } | null = null;
    for (const order of orders) {
      const paths: (Pt[] | null)[] = reqs.map(() => null);
      const costs: number[] = reqs.map(() => 0);
      for (const k of order) {
        const r = this.search(reqs[k]);
        paths[k] = r?.path ?? null;
        costs[k] = r?.cost ?? 1e6;
      }
      for (let pass = 0; pass < passes; pass++) {
        let changed = false;
        for (const k of order) {
          const old = paths[k];
          if (!old) continue;
          this.removeOccupied(old, reqs[k].net);
          const r = this.search(reqs[k]);
          if (!r) {
            this.addOccupied(old, reqs[k].net);
            continue;
          }
          if (JSON.stringify(r.path) !== JSON.stringify(old)) changed = true;
          paths[k] = r.path;
          costs[k] = r.cost;
        }
        if (!changed) break;
      }
      const total = costs.reduce((a, b) => a + b, 0);
      // この引き順の占有を取り消して次の順を試す
      for (let k = 0; k < reqs.length; k++) {
        const p = paths[k];
        if (p) this.removeOccupied(p, reqs[k].net);
      }
      if (!best || total < best.total - 1e-6) best = { total, paths };
    }
    for (let k = 0; k < reqs.length; k++) {
      const p = best!.paths[k];
      if (p) this.addOccupied(p, reqs[k].net);
    }
    return best!.paths;
  }

  /** A* の作業領域(探索ごとに確保し直さず、世代番号で無効化する) */
  private work?: { dist: Float64Array; prev: Int32Array; stamp: Uint32Array; gen: number };

  /**
   * まず始点・終点を囲む窓(余白 WINDOW_PAD)に探索を限定し、見つからなければ
   * 全域で探し直す(大きな図での速度対策)。
   */
  private search(req: RouteRequest): { path: Pt[]; cost: number } | null {
    const s = stubEnd(req.from);
    const g = stubEnd(req.to);
    const win = {
      x0: Math.min(s.x, g.x) - WINDOW_PAD,
      x1: Math.max(s.x, g.x) + WINDOW_PAD,
      y0: Math.min(s.y, g.y) - WINDOW_PAD,
      y1: Math.max(s.y, g.y) + WINDOW_PAD,
    };
    // 端点の周りが他ノードで塞がれている(ノード同士が重なっている)場合は、
    // 障害物を高コストで通れるようにして最後の手段とする
    return (
      this.searchIn(req, win, false) ??
      this.searchIn(req, null, false) ??
      this.searchIn(req, null, true)
    );
  }

  private searchIn(
    req: RouteRequest,
    win: { x0: number; x1: number; y0: number; y1: number } | null,
    soft: boolean,
  ): { path: Pt[]; cost: number } | null {
    const s = stubEnd(req.from);
    const g = stubEnd(req.to);
    const si = indexOf(this.xs, s.x);
    const sj = indexOf(this.ys, s.y);
    const gi = indexOf(this.xs, g.x);
    const gj = indexOf(this.ys, g.y);
    if (si < 0 || sj < 0 || gi < 0 || gj < 0) return null;
    const { nx, ny, xs, ys } = this;
    const startDir = dirOfSide(req.from.side);
    // 終点スタブはピンへ向かって side の逆向きに進む
    const goalDir = (dirOfSide(req.to.side) + 2) % 4;
    const N = nx * ny * 4;
    if (!this.work) {
      this.work = {
        dist: new Float64Array(N),
        prev: new Int32Array(N),
        stamp: new Uint32Array(N),
        gen: 0,
      };
    }
    const w = this.work;
    const gen = ++w.gen;
    const { dist, prev, stamp } = w;
    const distOf = (st: number) => (stamp[st] === gen ? dist[st] : Infinity);
    // 窓の添字範囲
    let i0 = 0;
    let i1 = nx - 1;
    let j0 = 0;
    let j1 = ny - 1;
    if (win) {
      while (i0 < nx - 1 && xs[i0] < win.x0) i0++;
      while (i1 > 0 && xs[i1] > win.x1) i1--;
      while (j0 < ny - 1 && ys[j0] < win.y0) j0++;
      while (j1 > 0 && ys[j1] > win.y1) j1--;
    }
    const heap = new Heap();
    const hOf = (i: number, j: number) => Math.abs(xs[i] - g.x) + Math.abs(ys[j] - g.y);
    const startState = (sj * nx + si) * 4 + startDir;
    dist[startState] = 0;
    prev[startState] = -1;
    stamp[startState] = gen;
    heap.push(hOf(si, sj), startState);
    const startCell = sj * nx + si;
    const goalCell = gj * nx + gi;
    let found = -1;
    while (heap.size > 0) {
      const st = heap.pop();
      const d = st & 3;
      const cell = st >> 2;
      const i = cell % nx;
      const j = (cell - i) / nx;
      const cur = distOf(st);
      if (cell === goalCell) {
        // 到着方向と終点スタブの向きが違えば曲がりが 1 つ増える(逆向きは不可)
        if (d === (goalDir + 2) % 4) continue;
        found = st;
        break;
      }
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d + 2) % 4) continue; // U ターン禁止
        const ni = i + DIRS[nd].x;
        const nj = j + DIRS[nd].y;
        if (ni < i0 || nj < j0 || ni > i1 || nj > j1) continue;
        const ncell = nj * nx + ni;
        const inObstacle = this.blocked[ncell] && ncell !== goalCell && ncell !== startCell;
        if (inObstacle && !soft) continue;
        const len = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]);
        const factor =
          nd % 2 === 0
            ? this.edgeFactor(this.hOcc, j * nx + Math.min(i, ni), req.net)
            : this.edgeFactor(this.vOcc, Math.min(j, nj) * nx + i, req.net);
        let c = cur + len * factor + (nd !== d ? BEND_COST : 0) + (inObstacle ? SOFT_BLOCK_COST : 0);
        if (this.crosses(ni, nj, nd % 2 === 0, req.net)) c += CROSS_COST;
        if (ncell === goalCell && nd !== goalDir) c += BEND_COST;
        const ns = ncell * 4 + nd;
        if (c < distOf(ns)) {
          dist[ns] = c;
          prev[ns] = st;
          stamp[ns] = gen;
          heap.push(c + hOf(ni, nj), ns);
        }
      }
    }
    if (found < 0) return null;
    const cells: Pt[] = [];
    for (let st = found; st >= 0; st = prev[st]) {
      const cell = st >> 2;
      const i = cell % nx;
      cells.push({ x: xs[i], y: ys[(cell - i) / nx] });
    }
    cells.reverse();
    const path = simplify([req.from.p, s, ...cells, g, req.to.p]);
    this.addOccupied(path, req.net);
    return { path, cost: dist[found] };
  }
}
