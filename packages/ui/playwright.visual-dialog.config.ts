import { defineConfig } from '@playwright/test'
import config from './playwright.dialog.config'
export default defineConfig({ ...config, testMatch: 'dialog-visual.spec.ts', grepInvert: undefined })
