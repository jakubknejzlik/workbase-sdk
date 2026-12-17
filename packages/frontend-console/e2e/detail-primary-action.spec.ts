import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }
const output = process.env.FORM_PRESENTATION_OUTPUT!
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const build = JSON.parse(readFileSync(resolve(import.meta.dirname, '../dist/build-meta.json'), 'utf8'))
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => {
  expect(build.sourceCommit).toBe(head); mkdirSync(output, { recursive: true })
  stop = await setup({ worker: 'detail-primary-action-worker.ts', seed: 'detail-information-seed.ts' })
})
test.afterAll(async () => { await stop?.() })
for (const locale of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) {
  test(`${locale}/${width}: explicit update replacement alongside CRUD update, shared dialog, exact-row once-only write and live revoke without fallback`, async ({ browser, request }) => {
    const labels = locale === 'cs' ? cs : en, name = locale === 'cs' ? 'Ověřit vzorek' : 'Check sample'
    const control = { Authorization: 'Bearer w29-local-control' }
    expect((await request.post(`${origin}/__test/allow`, { headers: control })).ok()).toBe(true)
    const headers = { Authorization: 'Bearer w29-owner-session', 'X-Organization-Id': 'org-a' }
    const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 1000 }, extraHTTPHeaders: { Authorization: headers.Authorization } })
    const state: Record<string, unknown> = { head, buildSourceCommit: build.sourceCommit, locale, width, accessibleName: name }
    try {
      await context.addInitScript(language => localStorage.setItem('console-language', language), locale)
      const page = await context.newPage(), errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      // Preserve failing DOM and names even when a first-fail stop prevents the happy-path manifest.
      try {
        await page.goto('/o/org-a/e/specimens/populated')
        // Header Edit below proves CRUD update; the selected action must also survive its replacement metadata.
        const actions = page.locator('.wb-write-actions'), primary = actions.getByRole('button', { name, exact: true })
        await expect(primary).toBeVisible(); await expect(primary).toHaveCount(1); await expect(primary).toHaveClass(/bg-primary/)
        await expect(actions.locator('button.bg-primary')).toHaveCount(1)
        await expect(actions.getByRole('button', { name: labels.edit, exact: true })).not.toHaveClass(/bg-primary/)
        const menu = actions.getByRole('button', { name: new RegExp(locale === 'cs' ? 'Akce' : 'Actions', 'i') })
        await menu.click(); await expect(page.getByRole('menuitem', { name: labels.delete, exact: true })).toHaveCount(1)
        await page.keyboard.press('Escape')
        await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))) })
        await page.screenshot({ path: join(output, `c8-${locale}-${width}-top.png`), fullPage: true, animations: 'disabled' })
        state.topAria = await actions.ariaSnapshot()
        await primary.click()
        const dialog = page.getByRole('dialog', { name, exact: true })
        await expect(dialog).toBeVisible()
        await dialog.locator('[data-write-field="count"] input').fill('3')
        await page.screenshot({ path: join(output, `c8-${locale}-${width}-dialog.png`), animations: 'disabled' })
        const submit = dialog.getByRole('button', { name, exact: true }), cancel = dialog.getByRole('button', { name: labels.cancel, exact: true })
        let release!: () => void
        const gate = new Promise<void>(done => { release = done }); let failedRequests = 0
        await page.route('**/commands/specimens/check', async route => { failedRequests++; await gate; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'service_unavailable' }) }) })
        await submit.click(); await expect(cancel).toBeDisabled(); await page.keyboard.press('Escape'); await expect(dialog).toBeVisible()
        release(); await expect(dialog.getByRole('alert')).toBeVisible(); await expect(cancel).toBeEnabled()
        expect(failedRequests).toBe(1)
        await page.screenshot({ path: join(output, `c8-${locale}-${width}-error.png`), animations: 'disabled' })
        await cancel.click()
        await expect(dialog.locator('[data-slot="discard-prompt"]')).toBeVisible()
        await dialog.getByRole('button', { name: locale === 'cs' ? 'Zahodit' : 'Discard', exact: true }).click()
        await expect(dialog).toHaveCount(0)
        await expect(primary).toBeFocused(); await page.unroute('**/commands/specimens/check')
        await primary.click(); await dialog.locator('[data-write-field="count"] input').fill('4')
        const writes: Record<string, unknown>[] = []
        page.on('request', req => { if (new URL(req.url()).pathname === '/commands/specimens/check') writes.push(req.postDataJSON()) })
        const response = page.waitForResponse(r => new URL(r.url()).pathname === '/commands/specimens/check' && r.request().method() === 'POST')
        await submit.click(); expect((await response).ok()).toBe(true); await expect(dialog).toHaveCount(0)
        expect(writes).toHaveLength(1); expect(writes[0]).toEqual({ specimen_id: 'populated', count: 4, idempotencyKey: expect.stringMatching(/^[a-f0-9-]{36}$/) })
        const check = await request.post(`${origin}/query`, { headers, data: { entity: 'specimens', select: ['id', 'quantity'], limit: 10 } })
        expect(check.ok()).toBe(true)
        const rows = (await check.json()).data
        expect(rows.find((r: any) => r.id === 'populated').quantity).toBe(4)
        expect(rows.find((r: any) => r.id === 'missing').quantity).toBe(12)
        state.writes = writes.slice(); state.correctRowVerified = true
        // Revoke on the real server while the existing shared dialog is open.
        await primary.click(); await dialog.locator('[data-write-field="count"] input').fill('5')
        expect((await request.post(`${origin}/__test/revoke`, { headers: control })).ok()).toBe(true)
        const refused = page.waitForResponse(r => new URL(r.url()).pathname === '/commands/specimens/check' && r.request().method() === 'POST')
        await submit.click(); expect((await refused).status()).toBe(403)
        await expect(primary).toHaveCount(0); await expect(dialog).toHaveCount(0)
        await expect(actions.locator('button.bg-primary')).toHaveCount(0)
        await expect(actions.getByRole('button', { name: labels.edit, exact: true })).toBeVisible()
        state.revokedAria = await actions.ariaSnapshot(); state.revokedNoFallback = true
        expect(errors).toEqual([]); state.pageErrors = errors
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({ path: join(output, `c8-${locale}-${width}-revoked.png`), fullPage: true, animations: 'disabled' })
      } catch (error) {
        writeFileSync(join(output, `c8-${locale}-${width}-failure.html`), await page.content())
        state.failureAria = await page.locator('body').ariaSnapshot(); state.error = String(error); throw error
      } finally { writeFileSync(join(output, `c8-${locale}-${width}.json`), JSON.stringify(state, null, 2)) }
    } finally { await context.close() }
    const denied = await browser.newContext({ baseURL: origin, viewport: { width, height: 1000 }, extraHTTPHeaders: { Authorization: 'Bearer w29-viewer-session' } })
    try {
      await denied.addInitScript(language => localStorage.setItem('console-language', language), locale)
      const page = await denied.newPage(); await page.goto('/o/org-a/e/specimens/populated')
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
      await expect(page.locator('.wb-write-actions button.bg-primary')).toHaveCount(0)
      state.deniedActorNoFallback = true
      writeFileSync(join(output, `c8-${locale}-${width}.json`), JSON.stringify(state, null, 2))
    } finally { await denied.close() }
  })
}
