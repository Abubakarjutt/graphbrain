import { defineConfig } from 'vitest/config'

// The tests talk to the local Supabase, so they need more than the default 5 s.
export default defineConfig({ test: { testTimeout: 20_000, hookTimeout: 20_000 } })
