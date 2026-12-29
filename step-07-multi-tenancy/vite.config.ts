import { defineConfig } from 'vite'
import { cloudflare } from '@cloudflare/vite-plugin'

export default defineConfig({
  plugins: [cloudflare()],
  build: {
    rollupOptions: {
      input: {
        index: 'src/index.ts'
      },
      external: ['cloudflare:workers']
    }
  }
})
