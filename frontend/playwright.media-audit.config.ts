import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './audit-tests',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:5199', serviceWorkers: 'block' },
  webServer: {
    command: 'npm run audit:hebrew',
    url: 'http://127.0.0.1:5199/hebrew-media-audit.html',
    reuseExistingServer: true,
  },
})
