import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        // The existing sentiment analyzer.
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        // The feedback synthesis pipeline, served at /synthesis.html.
        synthesis: fileURLToPath(new URL('./synthesis.html', import.meta.url)),
      },
    },
  },
  server: {
    proxy: {
      "/api": "http://localhost:3001",
    },
  },
})
