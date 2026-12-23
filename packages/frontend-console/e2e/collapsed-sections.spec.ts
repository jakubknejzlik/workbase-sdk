import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

const output = process.env.FORM_PRESENTATION_OUTPUT ?? join(tmpdir(), 'collapsed-sections')
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const build = JSON.parse(readFileSync(resolve(import.meta.dirname, '../dist/build-meta.json'), 'utf8'))
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => {
  expect(build.sourceCommit).toBe(head)
  mkdirSync(output, { recursive: true })
  stop = await setup({ worker: 'form-presentation-worker.ts', seed: 'form-presentation-seed.ts' })
})
test.afterAll(async () => { await stop?.() })
for (const locale of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) {
  test(`${locale}/${width}: C7 mounted disclosure, retained value and error reveal`, async ({ browser }) => {
    const labels = locale === 'cs' ? cs : en
    const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 1000 }, locale: locale === 'cs' ? 'cs-CZ' : 'en-US',
      extraHTTPHeaders: { Authorization: 'Bearer w29-owner-session', 'x-evidence-language': locale } })
    try {
      await context.addInitScript(language => localStorage.setItem('console-language', language), locale)
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto('/o/org-a/e/long_records')
      await page.getByRole('button', { name: new RegExp(locale === 'cs' ? 'Přidat' : 'Add', 'i') }).first().click()
      const dialog = page.getByRole('dialog')
      const toggle = dialog.getByRole('button', { name: locale === 'cs' ? 'Registrační údaje' : 'Registration details', exact: true })
      const field = dialog.locator('[data-write-field="entry_1"]')
      const input = field.locator('input')
      const node = await input.elementHandle()
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(field).toBeAttached()
      await expect(input).toBeHidden()
      expect(await toggle.getAttribute('aria-controls')).toBe(await field.getAttribute('id'))
      await dialog.locator('[data-write-field="name"] input').fill('C7 record')
      await page.screenshot({ path: join(output, `c7-${locale}-${width}-collapsed.png`), fullPage: true })
      await toggle.focus(); await page.keyboard.press('Enter')
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await input.fill('Retained draft')
      await page.screenshot({ path: join(output, `c7-${locale}-${width}-expanded.png`), fullPage: true })
      await toggle.click()
      await expect(input).toBeHidden()
      await page.keyboard.press('Space')
      await expect(input).toBeVisible()
      await expect(input).toHaveValue('Retained draft')
      expect(await input.evaluate((current, original) => current === original, node)).toBe(true)
      await input.clear()
      await toggle.click()
      await expect(input).toBeHidden()
      await dialog.getByRole('button', { name: labels.create, exact: true }).click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await expect(input).toBeVisible()
      await expect(input).toHaveAttribute('aria-invalid', 'true')
      await expect(input).toBeFocused()
      await expect(field.getByRole('alert')).toBeVisible()
      expect(await input.evaluate((current, original) => current === original, node)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      expect(errors).toEqual([])
      await page.screenshot({ path: join(output, `c7-${locale}-${width}-error.png`), fullPage: true })
      writeFileSync(join(output, `c7-${locale}-${width}.json`), JSON.stringify({ head, buildSourceCommit: build.sourceCommit, locale, width,
        initialCollapsed: true, mounted: true, retainedValue: 'Retained draft', sameInputNode: true, keyboard: ['Enter', 'Space'], errorRevealed: true, errorFocused: true, pageErrors: errors,
        screenshots: ['collapsed', 'expanded', 'error'].map(state => `c7-${locale}-${width}-${state}.png`) }, null, 2))
    } finally { await context.close() }
  })
}
