import { defineConfig } from '@playwright/test'
import { origin } from './e2e/runtime/setup'
export default defineConfig({ testDir: './e2e', testMatch: 'form-presentation.spec.ts', workers: 1, retries: 0, timeout: 60_000,
  grepInvert: /built-console RegistryForm long dialog/,
  reporter: [['list']], outputDir: process.env.C6_RESULTS,
  use: { baseURL: origin, browserName: 'chromium', trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
  },
})
