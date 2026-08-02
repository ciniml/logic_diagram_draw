import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    // import.meta.url 相対で WASM/リソースを読むため、事前バンドルから除外する
    exclude: ['@yowasp/yosys'],
  },
})
