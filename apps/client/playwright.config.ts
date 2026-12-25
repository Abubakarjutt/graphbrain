import { defineConfig, devices } from '@playwright/test'
import { API_PORT, PAGE_URL, STACK } from './e2e/stack'

// Needs the test stack: npm run stack:start -w @graphbrain/server
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  workers: 2,
  use: { baseURL: PAGE_URL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Playwright's WebKit, not Safari. It uses the other storage and no shared workers.
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    {
      command: `npx vite build e2e/harness --config vite.config.ts --outDir ../../dist/e2e --emptyOutDir && npx vite preview --outDir dist/e2e --port ${new URL(PAGE_URL).port} --strictPort`,
      url: PAGE_URL,
      reuseExistingServer: false,
    },
    {
      command: 'npx tsx src/index.ts',
      cwd: '../server',
      port: API_PORT,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: STACK.databaseUrl,
        SUPABASE_URL: STACK.supabaseUrl,
        SMTP_URL: STACK.smtpUrl,
        MAIL_FROM: 'Graphbrain <invites@example.com>',
        APP_URL: PAGE_URL,
        PORT: String(API_PORT),
      },
    },
  ],
})
