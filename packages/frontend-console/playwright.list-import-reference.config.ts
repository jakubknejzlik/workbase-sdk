import { defineConfig } from '@playwright/test'
import acceptance from './playwright.list-v2.config'

// private reference path, run on the maintainer harness
// Disable Playwright's automatic failure DOM snapshot as well as media capture.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1'
export default defineConfig({ ...acceptance, name: 'list-import-reference',
  testMatch: 'list-import-reference.spec.ts', grep: /@reference/, grepInvert: undefined,
  globalSetup: undefined, reporter: [['list']],
  use: { ...acceptance.use, trace: 'off', screenshot: 'off', video: 'off' },
})
