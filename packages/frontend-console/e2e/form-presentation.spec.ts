import { dialogChrome } from '../../ui/test/browser/dialog-assertions'
import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

const output = process.env.FORM_PRESENTATION_OUTPUT ?? join(tmpdir(), 'form-presentation')
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const build = JSON.parse(readFileSync(resolve(import.meta.dirname, '../dist/build-meta.json'), 'utf8'))
const measurements: unknown[] = []
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => {
  expect(build.sourceCommit).toBe(head)
  mkdirSync(output, { recursive: true })
  stop = await setup({ worker: 'form-presentation-worker.ts', seed: 'detail-information-seed.ts' })
})
test.afterAll(async () => {
  writeFileSync(join(output, 'measurements.json'), JSON.stringify({ head, build, measurements }, null, 2))
  await stop?.()
})
for (const locale of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) {
  test(`${locale}/${width}: grouped create and edit, spans, help, missing value and validation`, async ({ browser }) => {
    const labels = locale === 'cs' ? cs : en
    const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 1000 }, locale: locale === 'cs' ? 'cs-CZ' : 'en-US',
      extraHTTPHeaders: { Authorization: 'Bearer w29-owner-session', 'x-evidence-language': locale } })
    try {
      await context.addInitScript(language => localStorage.setItem('console-language', language), locale)
      const page = await context.newPage()
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      for (const mode of ['create', 'edit']) {
        await page.goto(mode === 'create' ? '/o/org-a/e/specimens' : '/o/org-a/e/specimens/missing')
        if (mode === 'create') await page.getByRole('button', { name: new RegExp(locale === 'cs' ? 'Přidat' : 'Add', 'i') }).first().click()
        else {
          const edit = page.getByRole('button', { name: labels.edit, exact: true })
          await expect(edit).toBeVisible()
          const compact = await edit.evaluate(node => {
            const s = getComputedStyle(node)
            return { background: s.backgroundColor, borderColor: s.borderColor, height: s.height, radius: s.borderRadius, color: s.color, shadow: s.boxShadow }
          })
          writeFileSync(join(output, `b-compact-${locale}-${width}.json`), JSON.stringify({ head, buildSourceCommit: build.sourceCommit, compact }, null, 2))
          // #477: outlined like the reference detail header, replacing the earlier unframed 32px fill.
          expect(compact.height).toBe('40px'); expect(compact.background).toBe('oklch(1 0 0)'); expect(compact.radius).toBe('9px')
          await edit.click()
        }
        const dialog = page.getByRole('dialog')
        const grid = dialog.locator('.registry-form-grid')
        await expect(grid).toBeVisible()
        await expect(grid.locator('[data-form-section]')).toHaveCount(2)
        const name = dialog.locator('[data-write-field="name"] input')
        const note = dialog.locator('[data-write-field="note"] textarea')
        await expect(note).toHaveValue('')
        const help = dialog.locator('.registry-form-help')
        await expect(help).toBeVisible()
        await expect(help).toHaveText(locale === 'cs' ? 'Zachovejte původní registrační údaje. <b>Text, nikoli HTML.</b>' : 'Keep the original registration details. <b>Text, not HTML.</b>')
        await expect(help).toContainText('<b>')
        await expect(help.locator('b')).toHaveCount(0)
        expect(await note.getAttribute('aria-describedby')).toBe(await help.getAttribute('id'))
        const quantity = dialog.locator('[data-write-field="quantity"] input')
        if (mode === 'create') await name.fill('New member / Nový člen')
        await quantity.fill('-1')
        await dialog.getByRole('button', { name: mode === 'create' ? labels.create : labels.save, exact: true }).click()
        await expect(dialog.locator('[data-slot="form-message"]')).toBeVisible()
        await expect(quantity).toHaveAttribute('aria-invalid', 'true')
        await page.evaluate(async () => { await document.fonts.ready })
        await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        const metrics = await grid.evaluate(element => {
          const styles = (node: Element) => { const s = getComputedStyle(node); return { font: s.fontSize, color: s.color, lineHeight: s.lineHeight, marginTop: s.marginTop, marginBottom: s.marginBottom, paddingBottom: s.paddingBottom } }
          const fields = [...element.querySelectorAll('[data-write-field]')]
          const rects = fields.map(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })
          const s = getComputedStyle(element)
          const headings = [...element.querySelectorAll('[data-form-section]')]
          const sectionGaps = headings.map((heading, index) => {
            // Measure actual sibling field boxes, preserving the flat field lifecycle.
            const siblings = [...element.children]
            const headingIndex = siblings.indexOf(heading)
            const previousField = siblings.slice(0, headingIndex).reverse().find(node => node.matches('[data-write-field]'))
            const firstField = siblings.slice(headingIndex + 1).find(node => node.matches('[data-write-field]'))!
            const headingBox = heading.getBoundingClientRect()
            const previousFieldBox = previousField?.getBoundingClientRect()
            const firstFieldBox = firstField.getBoundingClientRect()
            return { index, text: heading.textContent, precedingField: previousField?.getAttribute('data-write-field') ?? null,
              firstField: firstField.getAttribute('data-write-field'), headingBox: headingBox.toJSON(),
              precedingFieldBox: previousFieldBox?.toJSON() ?? null, firstFieldBox: firstFieldBox.toJSON(),
              precedingFieldToHeading: index > 0 && previousFieldBox ? headingBox.top - previousFieldBox.bottom : null,
              headingToFirstField: firstFieldBox.top - headingBox.bottom }
          })
          return { columns: s.gridTemplateColumns, rowGap: s.rowGap, columnGap: s.columnGap, sectionGaps, rects,
            heading: styles(element.querySelector('[data-form-section]')!), section: styles(element.querySelectorAll('[data-form-section]')[1]),
            label: styles(element.querySelector('label')!), help: styles(element.querySelector('.registry-form-help')!) }
        })
        expect(metrics.rowGap).toBe('18px'); expect(metrics.columnGap).toBe('18px')
        expect(metrics.rects[0].y === metrics.rects[1].y).toBe(width > 680)
        expect(metrics.rects[2].width).toBeGreaterThanOrEqual(metrics.rects[0].width)
        expect(metrics.label.font).toBe('13px'); expect(metrics.help.font).toBe('11px')
        const file = `${mode}-${locale}-${width}.png`
        await page.screenshot({ path: join(output, file), fullPage: true })
        measurements.push({ locale, width, mode, file, metrics })
        // Verify the exact shared form breakpoint with the built stylesheet.
        if (locale === 'en' && width === 900 && mode === 'create') for (const probe of [681, 680]) {
          await page.setViewportSize({ width: probe, height: 1000 })
          const columns = await grid.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length)
          expect(columns).toBe(probe === 681 ? 2 : 1)
          measurements.push({ breakpointProbe: probe, columns })
        }
        await page.setViewportSize({ width, height: 1000 })
        await page.goto('/o/org-a/e/specimens')
      }
      expect(errors).toEqual([])
    } finally { await context.close() }
  })
}

// Built-console proof: genuine Worker catalog and generated create/edit dialogs.
test.describe('built-console RegistryForm long dialog', () => {
  test.beforeAll(async () => {
    await stop?.()
    stop = await setup({ worker: 'form-presentation-worker.ts', seed: 'form-presentation-seed.ts' })
  })
  for (const locale of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) for (const mode of ['create', 'edit'] as const) {
    test(`${locale}/${width}/${mode}: long catalog form retains bounded chrome`, async ({ browser }) => {
      const labels = locale === 'cs' ? cs : en
      const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, locale: locale === 'cs' ? 'cs-CZ' : 'en-US',
        extraHTTPHeaders: { Authorization: 'Bearer w29-owner-session', 'x-evidence-language': locale } })
      try {
        await context.addInitScript(language => localStorage.setItem('console-language', language), locale)
        const page = await context.newPage()
        const errors: string[] = []
        page.on('pageerror', error => errors.push(error.message))
        await page.goto(mode === 'create' ? '/o/org-a/e/long_records' : '/o/org-a/e/long_records/long-record')
        if (mode === 'create') await page.getByRole('button', { name: new RegExp(locale === 'cs' ? 'Přidat' : 'Add', 'i') }).first().click()
        else await page.getByRole('button', { name: labels.edit, exact: true }).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog.locator('[data-write-field]')).toHaveCount(33)
        await expect(dialog.getByLabel(locale === 'cs' ? 'Doplňující registrační údaj 32' : 'Additional registration field 32', { exact: true })).toHaveCount(1)
        await dialogChrome(page, dialog, dialog.locator('[data-slot="mutation-footer"]'), `registry-${mode}-${locale}-${width}`, mode === 'edit' ? { name: labels.save, makeDirty: async () => {
          await dialog.getByLabel(locale === 'cs' ? 'Název záznamu' : 'Record name', { exact: true }).fill('Changed through real form input')
        } } : undefined)
        if (mode === 'edit') {
          await dialog.getByRole('button', { name: locale === 'cs' ? 'Zrušit' : 'Cancel', exact: true }).click()
          await expect(dialog.getByText(locale === 'cs' ? 'Zahodit změny?' : 'Discard changes?', { exact: true })).toBeVisible()
          await dialog.getByRole('button', { name: locale === 'cs' ? 'Zahodit' : 'Discard', exact: true }).click()
          await expect(dialog).toHaveCount(0)
        }
        expect(errors).toEqual([])
      } finally { await context.close() }
    })
  }
})
