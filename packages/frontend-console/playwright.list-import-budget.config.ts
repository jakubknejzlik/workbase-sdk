import { defineConfig } from '@playwright/test'
import acceptance from './playwright.list-v2.config'
import { budgetProject } from './e2e/runtime/list-build'

export default defineConfig({ ...acceptance, name: budgetProject,
  testMatch: 'list-import-acceptance.spec.ts', grep: /@instrumented/, grepInvert: undefined,
})
