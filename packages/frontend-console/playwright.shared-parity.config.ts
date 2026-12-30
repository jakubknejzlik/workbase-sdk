import { defineConfig } from '@playwright/test'
import { origin } from './e2e/runtime/setup'
export default defineConfig({ testDir: './e2e', testMatch: 'shared-parity.spec.ts', workers: 1, retries: 0, timeout: 60_000,
  globalSetup: './e2e/runtime/list-build.ts', reporter: 'list', outputDir: 'test-results/shared-parity',
  use: { baseURL: origin, browserName: 'chromium', trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} },
})
