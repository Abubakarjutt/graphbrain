import { defineConfig, devices } from '@playwright/test'

const URL = 'http://localhost:55374'

// The design system in real browsers. Needs no backend.
export default defineConfig({
  testDir: './e2e-ui',
  use: { baseURL: URL },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command:
      'npx vite build e2e-ui/harness --config vite.config.ts --outDir ../../dist/e2e-ui --emptyOutDir && npx vite preview --outDir dist/e2e-ui --port 55374 --strictPort',
    url: URL,
    reuseExistingServer: false,
  },
})
