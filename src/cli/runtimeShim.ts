/**
 * Bun/Deno 対策: elkjs の fake worker は `self` グローバルの有無で
 * worker スクリプト側かどうかを判定するため、`self` を定義する Bun/Deno では
 * worker 側と誤判定して Worker クラスが export されなくなる。
 * CLI では `self` は不要なので、elkjs のロード前に消しておく。
 * (エントリの最初の import としてこのモジュールを読み込むこと)
 */
if (typeof globalThis.self !== 'undefined' && typeof globalThis.document === 'undefined') {
  Reflect.deleteProperty(globalThis, 'self');
}

export {};
