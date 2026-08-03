import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  repository?: { url?: string }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // GitHub Pages(サブパス配信)でも動くよう相対パスで出力する
  base: './',
  define: {
    // ツールバーの GitHub リンク(URL は package.json の repository が一元管理)
    __REPO_URL__: JSON.stringify(pkg.repository?.url ?? ''),
  },
  optimizeDeps: {
    // import.meta.url 相対で WASM/リソースを読むため、事前バンドルから除外する
    exclude: ['@yowasp/yosys'],
  },
})
