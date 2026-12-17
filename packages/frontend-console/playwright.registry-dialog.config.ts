import { defineConfig } from '@playwright/test'
import config from './playwright.form-presentation.config'
export default defineConfig({ ...config, grepInvert: undefined, grep: /built-console RegistryForm long dialog/ })
