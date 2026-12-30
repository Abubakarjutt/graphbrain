import { defineConfig, devices } from '@playwright/test'
import { API_PORT, APP_API_PORT, APP_URL, PAGE_URL, STACK } from './e2e/stack'

const api = (port: number, appUrl: string) => ({
  command: 'npx tsx src/index.ts',
  cwd: '../server',
  port,
  reuseExistingServer: false,
  env: {
    DATABASE_URL: STACK.databaseUrl,
    SUPABASE_URL: STACK.supabaseUrl,
    SUPABASE_SECRET_KEY: STACK.secretKey,
    SMTP_URL: STACK.smtpUrl,
    MAIL_FROM: 'Graphbrain <invites@example.com>',
    APP_URL: appUrl,
    PORT: String(port),
  },
})

// Needs the test stack: npm run stack:start -w @graphbrain/server
export default defineConfig({
  testDir: './e2e',
  testIgnore: 'editor/**', // npm run test:editor, without the stack
  timeout: 90_000,
  expect: { timeout: 30_000 },
  workers: 2,
  use: { baseURL: PAGE_URL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Playwright's WebKit, not Safari. It uses the other storage and no shared workers.
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    // taskPanel stays off firefox: its fixtures.ts context has no home-folder fix, and firefox times out
    // setting that context up (device.ts, which policy uses, applies the fix and passes).
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: /(offline|journey|perf|board|policy)\.spec/ },
  ],
  webServer: [
    {
      command: `npx vite build e2e/harness --config vite.config.ts --outDir ../../dist/e2e --emptyOutDir && npx vite preview --outDir dist/e2e --port ${new URL(PAGE_URL).port} --strictPort`,
      url: PAGE_URL,
      reuseExistingServer: false,
    },
    {
      command: `npx vite build --outDir dist/e2e-app && npx vite preview --outDir dist/e2e-app --host 127.0.0.1 --port ${new URL(APP_URL).port} --strictPort`,
      url: APP_URL,
      reuseExistingServer: false,
      env: {
        VITE_SUPABASE_URL: STACK.supabaseUrl,
        VITE_SUPABASE_PUBLISHABLE_KEY: STACK.publishableKey,
        VITE_API_URL: `http://127.0.0.1:${APP_API_PORT}`,
        VITE_POWERSYNC_URL: STACK.powerSyncUrl,
      },
    },
    api(API_PORT, PAGE_URL),
    api(APP_API_PORT, APP_URL),
  ],
})
