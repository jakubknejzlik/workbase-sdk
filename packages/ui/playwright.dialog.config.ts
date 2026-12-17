import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './test/browser', testMatch: 'bounded-dialog.spec.ts', workers: 1, retries: 0,
  grepInvert: /RegistryForm/, reporter: 'list', outputDir: process.env.C6_RESULTS,
  use: { baseURL: 'http://127.0.0.1:19820', browserName: 'chromium', trace: 'retain-on-failure' },
  webServer: {
    command: 'bun node_modules/vite/bin/vite.js test/browser --config vite.config.ts --host 127.0.0.1 --port 19820 --strictPort',
    cwd: import.meta.dirname, url: 'http://127.0.0.1:19820/bounded-dialog.html',
  },
})
