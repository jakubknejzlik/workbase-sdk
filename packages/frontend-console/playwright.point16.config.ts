import { defineConfig } from '@playwright/test'
import { origin } from './e2e/runtime/setup'
const output = process.env.POINT16_OUTPUT
if (!output) throw new Error('POINT16_OUTPUT required')
export default defineConfig({
  testDir: './e2e', testMatch: ['point16-header-actions.spec.ts', 'point16-operability.spec.ts'],
  workers: 1, retries: 0, timeout: 60_000,
  globalSetup: './e2e/runtime/list-build.ts',
  reporter: [['list'], ['json', { outputFile: `${output}/results.json` }]],
  outputDir: `${output}/test-results`,
  use: { baseURL: origin, browserName: 'chromium', trace: 'retain-on-failure',
    extraHTTPHeaders: { Authorization: 'Bearer list-v2-admin-session' } },
})
