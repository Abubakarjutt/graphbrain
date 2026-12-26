import { defineConfig } from 'vitest/config'

// Node by default, with a real SQLite from @powersync/node. The browser's database
// needs a real browser: e2e/.
export default defineConfig({ test: { include: ['src/**/*.test.{ts,tsx}'], setupFiles: ['./test/setup.ts'] } })
