import { defineConfig } from 'vitest/config'

// Real browsers test the rest: e2e/.
export default defineConfig({ test: { include: ['src/**/*.test.{ts,tsx}'] } })
