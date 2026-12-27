import { defineConfig, devices } from '@playwright/test'

const URL = 'http://localhost:55376'

// The editor of descriptions in real browsers, with real keys. Needs no backend.
export default defineConfig({
  testDir: './e2e/editor',
  outputDir: './test-results/editor',
  timeout: 60_000,
  fullyParallel: true,
  use: { baseURL: URL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Playwright's WebKit, not Safari.
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command:
      'npx vite build e2e/editor/harness --outDir ../../../dist/e2e-editor --emptyOutDir && npx vite preview --outDir dist/e2e-editor --port 55376 --strictPort',
    url: URL,
    reuseExistingServer: false,
  },
})
