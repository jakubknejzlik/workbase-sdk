import type { FullConfig } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const budgetProject = 'list-import-budget'
const root = resolve(import.meta.dirname, '../..')
export const cleanConsoleDirectory = resolve(root, 'dist')
// Ignored test output, outside the distribution consumed by acceptance and pack.
export const budgetConsoleDirectory = resolve(root, 'test-results/list-import-budget/dist')
export const consoleDirectory = (project: string) => project === budgetProject ? budgetConsoleDirectory : cleanConsoleDirectory

export function assertConsoleBundle(directory: string, instrumented: boolean) {
  const files = (path: string): string[] => readdirSync(path, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(path, entry.name)) : [join(path, entry.name)])
  const entries = files(directory)
  if (!entries.some(path => path.endsWith('.js'))) throw new Error(`Missing console JavaScript bundle: ${directory}`)
  const markers = entries.filter(path => readFileSync(path).includes('__c2aBudgetProbe'))
  if (Boolean(markers.length) !== instrumented) throw new Error(`Expected ${instrumented ? 'instrumented' : 'clean'} console bundle: ${directory}; probe markers in ${markers.length} files`)
  console.log(`[list-build] ${instrumented ? 'instrumented' : 'clean'} bundle verified: ${directory}; probe markers in ${markers.length} files`)
}

export default function verifyConsoleBundles(config: FullConfig) {
  for (const project of config.projects) assertConsoleBundle(consoleDirectory(project.name), project.name === budgetProject)
}
