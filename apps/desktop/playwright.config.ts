import { defineConfig } from '@playwright/test'
import { STACK } from '../client/e2e/stack'
import { API_PORT } from './e2e/mac'

// Needs the test stack: npm run stack:start -w @graphbrain/server
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/build.ts',
  globalTeardown: './e2e/unregister.ts',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  workers: 1, // the cables have fixed ports, which are built into the app
  webServer: {
    command: 'npx tsx src/index.ts',
    cwd: '../server',
    port: API_PORT,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: STACK.databaseUrl,
      SUPABASE_URL: STACK.supabaseUrl,
      SUPABASE_SECRET_KEY: STACK.secretKey,
      SMTP_URL: STACK.smtpUrl,
      MAIL_FROM: 'Graphbrain <invites@example.com>',
      APP_URL: 'http://127.0.0.1:55374',
      PORT: String(API_PORT),
    },
  },
})
