import { defineConfig } from '@playwright/test'
import { origin } from './e2e/runtime/setup'
export default defineConfig({ testDir: './e2e', testMatch: 'overflow-hint.spec.ts', workers: 1, retries: 0, timeout: 60_000,
  globalSetup: './e2e/runtime/list-build.ts', reporter: 'list', outputDir: process.env.OVERFLOW_HINT_OUTPUT ?? 'test-results/overflow-hint',
  use: { baseURL: origin, browserName: 'chromium', trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} },
})
