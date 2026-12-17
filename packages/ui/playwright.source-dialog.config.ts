import { defineConfig } from '@playwright/test'
import config from './playwright.dialog.config'
// Source component harness, not built console. All original eight combinations.
export default defineConfig({ ...config, grepInvert: undefined, grep: /RegistryForm/ })
