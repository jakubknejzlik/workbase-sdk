import { defineConfig } from '@playwright/test'
import { origin } from './e2e/runtime/setup'
export default defineConfig({ testDir: './e2e', testMatch: 'detail-primary-action.spec.ts', workers: 1, retries: 0, maxFailures: 1, timeout: 60_000,
  reporter: [['list']], outputDir: process.env.C6_RESULTS,
  use: { baseURL: origin, browserName: 'chromium', trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
  },
})
