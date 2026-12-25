import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  // Workers and WASM, see "Setup that mattered" in docs/superpowers/notes/stage-1-proofs.md.
  optimizeDeps: { exclude: ['@powersync/web'] },
  worker: { format: 'es' },
})
