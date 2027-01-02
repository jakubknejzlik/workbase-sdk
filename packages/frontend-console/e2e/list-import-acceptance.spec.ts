import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import { readFileSync, readdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import setup, { origin } from './runtime/setup'
import { installImportBudgetProbe } from './runtime/list-import-budget'
import { budgetProject, consoleDirectory } from './runtime/list-build'
import { gotoSDK, observeSDKStylesheet } from './list-v2-readiness'
import { output, record, provenance, result } from './list-v2-evidence'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

test.use({ extraHTTPHeaders: { Authorization: 'Bearer list-v2-admin-session', 'X-Organization-Id': 'org-a', Origin: origin } })
const copies = { en, cs }, widths = [390, 900, 1280, 1440]
const route = '/o/org-a/e/worker'
let stop: (() => Promise<void>) | undefined
let runtimeDirectory: string | undefined
let writes: { method: string; path: string; body: any; key: string | undefined; at: number }[] = []
let queries: any[] = []
let browserEvents: string[] = []
let requestCounts: Record<string, number> = {}
test.beforeAll(async ({ browser }, info) => {
  const before = new Set(readdirSync(tmpdir()))
  const directory = consoleDirectory(info.project.name)
  stop = await setup({ worker: 'list-import-worker.ts', seed: 'list-import-seed.ts' }, directory)
  runtimeDirectory = readdirSync(tmpdir()).filter(name => name.startsWith('w29-runtime-') && !before.has(name)).map(name => join(tmpdir(), name))[0]
  provenance(browser.version(), directory)
  record('spec', 'sha256', createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex'))
})
test.afterAll(async () => { try { if (runtimeDirectory) copyFileSync(join(runtimeDirectory, 'worker.log'), join(output, `worker-${process.pid}.log`)) } finally { await stop?.() } })
test.beforeEach(async ({ page }, info) => {
  writes = []; queries = []; browserEvents = []; requestCounts = {}; observeSDKStylesheet(page)
  page.on('console', message => { if (message.text().includes('[Mc')) browserEvents.push(message.text()) })
  page.on('pageerror', error => browserEvents.push(error.message))
  if (info.project.name === budgetProject) await page.addInitScript(installImportBudgetProbe)
  await page.addInitScript(() => {
    const starts: { path: string; method: string; at: number; monotonic: number }[] = []
    ;(window as any).__c2aDispatches = starts
    const nativeFetch = window.fetch
    window.fetch = function(input, init) {
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      if (/^\/api\/(worker|team)(\/|$)/.test(path) && ['POST', 'PATCH'].includes(method)) starts.push({ path, method, at: Date.now(), monotonic: performance.now() })
      return nativeFetch.call(window, input, init)
    }
  })
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    const group = `${request.method()} ${path.startsWith('/api/worker/') ? '/api/worker/:id' : path.startsWith('/assets/') ? '/assets/*' : path}`; requestCounts[group] = (requestCounts[group] ?? 0) + 1
    if (/^\/api\/(worker|team)(\/|$)/.test(path) && ['POST', 'PATCH'].includes(request.method())) writes.push({ path, method: request.method(), body: request.postDataJSON(), key: request.headers()['idempotency-key'], at: Date.now() })
    if (path === '/query') queries.push(request.postDataJSON())
  })
})
test.afterEach(async ({ page, request }, info) => {
  if (info.status !== info.expectedStatus) record('failure-db', info.title, await db(request))
  record('browser-dispatch', info.title, await page.evaluate(() => (window as any).__c2aDispatches ?? []).catch(() => []))
  record('C2a', info.title, { status: info.status, writes, queries, requestCounts, browserEvents, errors: info.errors, url: page.url() }); result(info)
})
const dialog = (page: Page) => page.getByRole('dialog')
const state = (page: Page) => page.locator('[data-import-state]')
const row = (page: Page, number: number) => page.locator(`[data-import-row="${number}"]`)
async function db(request: APIRequestContext) { const response = await request.get('/__c2a/readback'); expect(response.ok()).toBe(true); const snapshot = await response.json(); record('readback', String(Date.now()), snapshot); return snapshot }
const audits = (snapshot: any, id: string) => snapshot.audit_outbox.filter((entry: any) => JSON.parse(entry.payload).entity_id === id)
async function open(page: Page, language: 'en' | 'cs' = 'en', width = 1280, entity = 'worker') {
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, `/o/org-a/e/${entity}`)
  await expect(page.getByRole('button', { name: copies[language].importAction, exact: true })).toBeEnabled()
  await page.getByRole('button', { name: copies[language].importAction, exact: true }).click()
  await expect(dialog(page)).toHaveAccessibleName(`${copies[language].importTitle.replace('{{entity}}', entity === 'team' ? 'Team' : 'Worker')} · ${copies[language].importStep_choose}`)
}
async function file(page: Page, csv: string, language: 'en' | 'cs' = 'en', mode = 'mixed') {
  const copy = copies[language]
  await dialog(page).getByRole('combobox', { name: copy.importMode, exact: true }).selectOption(mode)
  await dialog(page).getByLabel(copy.importFile, { exact: true }).setInputFiles({ name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
}
async function preview(page: Page, csv: string, language: 'en' | 'cs' = 'en', mode = 'mixed', readinessTimeout = 30_000) {
  await file(page, csv, language, mode)
  await dialog(page).getByRole('button', { name: copies[language].importValidate, exact: true }).click()
  await expect(state(page)).toHaveAttribute('data-import-state', 'preview', { timeout: readinessTimeout })
}
async function commit(page: Page, language: 'en' | 'cs' = 'en') {
  await dialog(page).getByRole('button', { name: copies[language].importReview, exact: true }).click()
  await dialog(page).getByRole('button', { name: new RegExp(language === 'en' ? '^Import \\d+ records$' : '^Importovat \\d+') }).click()
}
async function complete(page: Page) { await expect(state(page)).toHaveAttribute('data-import-state', 'completed', { timeout: 360_000 }); await expect(dialog(page).getByRole('progressbar')).toHaveAttribute('value', await dialog(page).getByRole('progressbar').getAttribute('max') ?? ''); await expect(dialog(page).getByRole('button', { name: en.importDownload, exact: true }).or(dialog(page).getByRole('button', { name: cs.importDownload, exact: true }))).toBeEnabled() }
async function importBudget(page: Page, cell: string, expected: Record<string, number>) {
  const probe = await page.evaluate(() => {
    const { samples, grants, fetches, errors } = (window as any).__c2aBudgetProbe
    return { samples, grants, fetches, errors }
  })
  const imported = probe.fetches.filter((item: any) => item.grant !== null), ambient = probe.fetches.filter((item: any) => item.grant === null)
  const gaps = (items: any[], clock: string) => items.slice(1).map((item, n) => item[clock] - items[n][clock])
  const stats = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b)
    return { min: sorted[0] ?? null, p1: sorted[Math.floor((sorted.length - 1) * 0.01)] ?? null, p50: sorted[Math.floor((sorted.length - 1) * 0.5)] ?? null }
  }
  const windows = (clock: string) => imported.map((start: any) => ({ at: start[clock], count: imported.filter((item: any) => item[clock] >= start[clock] && item[clock] < start[clock] + 1000).length }))
  const dateWindows = windows('at'), monotonicWindows = windows('monotonic')
  const counts = (items: any[], key: (item: any) => string) => items.reduce((all: Record<string, number>, item: any) => { const name = key(item); all[name] = (all[name] ?? 0) + 1; return all }, {})
  const importNetworkCounts = counts(imported, item => { const path = new URL(item.path, origin).pathname; return `${item.method} ${path.startsWith('/api/worker/') ? '/api/worker/:id' : path}` })
  const ambientNetworkCounts = Object.fromEntries(Object.entries(requestCounts).map(([key, count]) => [key, count - (importNetworkCounts[key] ?? 0)]).filter(([, count]) => count !== 0))
  const grantGaps = gaps(probe.grants, 'at')
  const attemptVsGrantOffsets = probe.grants.filter((grant: any) => grant.attemptStarted).map((grant: any) => ({ index: grant.index, sample: grant.sample, attemptSample: grant.attemptStarted.sample, at: grant.attemptStarted.at - grant.at, monotonic: grant.attemptStarted.monotonic - grant.monotonic }))
  const receipt = {
    measurement: 'e2e build supplies existing ImportHost.now; read/refresh/settled callbacks use the last sample, writes use the preceding sample before attempt.startedAt (controller:78,210,216); fetch starts join grants by callback provenance and path/body; all other fetches are ambient',
    clock: 'Date.now for scheduler grants; fetch windows checked independently on Date.now and performance.now without rounding',
    grantCount: probe.grants.length, grantGaps, attemptVsGrantOffsets, attemptVsGrantOffsetCount: attemptVsGrantOffsets.length, nonzeroAttemptVsGrantOffsetCount: attemptVsGrantOffsets.filter((offset: any) => offset.at !== 0).length,
    schedulerGaps: stats(grantGaps), fetchGaps: stats(gaps(imported, 'at')), monotonicFetchGaps: stats(gaps(imported, 'monotonic')),
    maxWindowCount: Math.max(0, ...dateWindows.map((item: any) => item.count)), monotonicMaxWindowCount: Math.max(0, ...monotonicWindows.map((item: any) => item.count)), window: '[t, t + 1000 ms)',
    countsPerKind: counts(imported, item => item.kind), expected, importCount: imported.length,
    ambientCount: ambient.length, ambientCounts: counts(ambient, item => `${item.method} ${item.path}`), ambient,
    networkRequestCounts: requestCounts, ambientNetworkCounts, ambientNetworkCount: Object.values(ambientNetworkCounts).reduce<number>((sum, count) => sum + Number(count), 0),
    violatingWindows: dateWindows.filter((item: any) => item.count > 5), monotonicViolatingWindows: monotonicWindows.filter((item: any) => item.count > 5), ...probe,
  }
  // Persist full evidence before any budget assertion, including on a product finding.
  record('shared-budget', cell, receipt)
  expect(probe.errors, 'probe must not lose a slot').toEqual([])
  expect(probe.grants.length, 'real UI must use instrumented host seam').toBeGreaterThan(0)
  expect(imported.map((item: any) => item.grant), 'every slot has exactly one attributed fetch').toEqual(probe.grants.map((item: any) => item.index))
  expect(receipt.countsPerKind).toEqual(expected)
  for (const gap of gaps(probe.grants, 'at')) expect(gap, 'adjacent slot grants on scheduler Date.now').toBeGreaterThanOrEqual(200)
  expect(receipt.maxWindowCount, 'PRODUCT finding if import-only browser starts exceed 5 in [t,t+1000)').toBeLessThanOrEqual(5)
  expect(receipt.monotonicMaxWindowCount, 'PRODUCT finding if import-only performance.now starts exceed 5 in [t,t+1000)').toBeLessThanOrEqual(5)
}
async function geometry(page: Page, key: string) {
  const d = dialog(page)
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))) })
  await expect(d).toBeVisible(); await expect(d).toHaveAccessibleName(/.+/)
  await expect.poll(() => d.evaluate(node => node.contains(document.activeElement))).toBe(true)
  const receipt = await d.evaluate(node => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    const header = node.querySelector('[data-slot="dialog-header"]')!, footer = node.querySelector('[data-slot="mutation-footer"]')!, body = node.querySelector('[data-slot="form-dialog-body"]')!
    return { descriptionLength: node.querySelector('[data-slot="dialog-description"]')?.textContent?.length ?? 0, role: node.getAttribute('role'), accessibleName: node.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent).join(' '), DPR: devicePixelRatio, fontFamily: getComputedStyle(node).fontFamily, paddingTop: parseFloat(getComputedStyle(node).scrollPaddingTop), paddingBottom: parseFloat(getComputedStyle(node).scrollPaddingBottom), viewport: { width: innerWidth, height: innerHeight }, dialog: box(node), header: box(header), footer: box(footer), body: box(body), headerMeasured: (node as HTMLElement).style.getPropertyValue('--wb-dialog-header-height'), marker: node.classList.contains('wb-bounded-dialog'), scroll: [document.documentElement, node, body, footer].map(el => ({ width: el.clientWidth, scrollWidth: el.scrollWidth })), focus: { bounds: box(document.activeElement!), inHeader: header.contains(document.activeElement), tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.slice(0, 120), inside: node.contains(document.activeElement) } }
  })
  record('geometry', key, receipt)
  for (const [part, box] of Object.entries({ dialog: receipt.dialog, header: receipt.header, footer: receipt.footer })) {
    expect(box.left, `${part} left`).toBeGreaterThanOrEqual(0); expect(box.right, `${part} right`).toBeLessThanOrEqual(receipt.viewport.width)
    expect(box.top, `${part} top`).toBeGreaterThanOrEqual(0); expect(box.bottom, `${part} bottom in viewport`).toBeLessThanOrEqual(receipt.viewport.height)
    expect(box.height).toBeGreaterThan(0)
  }
  expect(receipt.footer.bottom, 'footer is not clipped by dialog').toBeLessThanOrEqual(receipt.dialog.bottom)
  expect(receipt.footer.top, 'footer below header').toBeGreaterThanOrEqual(receipt.header.bottom)
  for (const el of receipt.scroll) expect(el.scrollWidth, 'no horizontal scroll').toBeLessThanOrEqual(el.width)
  await page.screenshot({ path: `${output}/${key}-initial.png`, animations: 'disabled' })
  const lastAction = d.locator('[data-slot="mutation-footer"] button:not(:disabled)').last()
  for (let attempt = 0; attempt < 12 && !await lastAction.evaluate(node => node === document.activeElement); attempt++) await page.keyboard.press('Tab')
  await expect(lastAction).toBeFocused()
  const focusedFooter = await d.evaluate(node => {
    const footer = node.querySelector('[data-slot="mutation-footer"]')!.getBoundingClientRect(), header = node.querySelector('[data-slot="dialog-header"]')!.getBoundingClientRect(), focused = document.activeElement!.getBoundingClientRect()
    return { footer: footer.toJSON(), header: header.toJSON(), focused: focused.toJSON(), paddingTop: parseFloat(getComputedStyle(node).scrollPaddingTop), paddingBottom: parseFloat(getComputedStyle(node).scrollPaddingBottom) }
  })
  record('footer-focus', key, focusedFooter)
  expect(focusedFooter.footer.bottom, 'keyboard footer stays in viewport').toBeLessThanOrEqual(page.viewportSize()!.height)
  expect(focusedFooter.focused.top, 'keyboard footer action not covered by oversized header').toBeGreaterThanOrEqual(focusedFooter.header.bottom)
  expect(focusedFooter.focused.bottom, 'keyboard footer action not clipped').toBeLessThanOrEqual(focusedFooter.footer.bottom)
  expect(focusedFooter.paddingTop, 'footer focus scroll reserve clears actual header').toBeGreaterThan(focusedFooter.header.height)
  expect(focusedFooter.paddingBottom, 'footer focus scroll reserve clears actual footer').toBeGreaterThan(focusedFooter.footer.height)
  await page.screenshot({ path: `${output}/${key}.png`, animations: 'disabled' })
  return receipt
}
async function inject(page: Page, status: number, at = 1, retry = '3') {
  let starts = 0
  await page.route('**/api/worker**', async intercepted => {
    if (!['POST', 'PATCH'].includes(intercepted.request().method())) return intercepted.continue()
    if (++starts !== at) return intercepted.continue()
    await intercepted.fulfill({ status, headers: { 'Retry-After': retry }, contentType: 'application/json', body: JSON.stringify({ error: status === 409 ? 'version_conflict' : 'validation_error' }) })
  })
}
const invalidCsv = (tag: string) => `id,name,status,amount,due_on\n,${tag},active,1,2026-01-01T00:00:00Z\n,enum-bad,BAD,,\n,int-bad,,oops,\n,date-bad,,,tomorrow\n,,active,,\nw002,dup-a,,,\nw002,dup-b,,,\nno-such-id,missing,,,`
function interpolate(text: string, values: Record<string, number>) { const expected = Object.entries(values).reduce((text, [key, value]) => text.replace(`{{${key}}}`, String(value)), text); expect(expected).not.toContain('{{'); return expected }
for (const language of ['en', 'cs'] as const) for (const width of widths) {
  const copy = copies[language], cell = `${language}-${width}`
  test(`C2a B01 ${cell} real wizard header, dismissal and focus`, async ({ page }) => {
    await open(page, language, width)
    expect(writes).toHaveLength(0)
    await expect(dialog(page).locator('input[type="file"]')).toHaveAttribute('accept', '.csv,text/csv')
    await geometry(page, `B01-${cell}`)
    await page.keyboard.press('Tab'); expect(await dialog(page).evaluate(node => node.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Shift+Tab'); expect(await dialog(page).evaluate(node => node.contains(document.activeElement))).toBe(true)
    for (const close of ['escape', 'x', 'cancel']) {
      if (close === 'escape') await page.keyboard.press('Escape')
      else await dialog(page).getByRole('button', { name: close === 'x' ? copy.close : copy.cancel, exact: true }).click()
      await expect(dialog(page)).toHaveCount(0); await expect(page.getByRole('button', { name: copy.importAction, exact: true })).toBeFocused()
      const trigger = page.getByRole('button', { name: copy.importAction, exact: true })
      await expect(trigger.locator('[data-import-icon="upload"]')).toHaveCount(1)
      await expect(trigger).toHaveClass(/border/)
      const ordering = await trigger.evaluate(node => { const buttons = Array.from(node.parentElement!.querySelectorAll('button')); return buttons.map(button => button.textContent) })
      record('header', cell, ordering); expect(ordering).toEqual([copy.importAction, language === 'en' ? 'Add record' : 'Přidat záznam'])
      await trigger.click()
    }
    expect(writes).toHaveLength(0)
  })
  test(`C2a B03 ${cell} two create two update unchanged real DB audit`, async ({ page, request }) => {
    const tag = `B03-${cell}`
    const created: { id: string; name: string }[] = []
    for (let i = 0; i < 3; i++) { const response = await request.post('/api/worker', { data: { name: `${tag}-before-${i}`, code: tag } }); expect(response.status()).toBe(201); created.push(await response.json()) }
    const before = await db(request)
    await open(page, language, width)
    await file(page, `id,name,code\n,${tag}-new-a,${tag}\n,${tag}-new-b,${tag}\n${created[0].id},${tag}-after-a,\n${created[1].id},${tag}-after-b,\n${created[2].id},${created[2].name},`, language)
    const title = copy.importTitle.replace('{{entity}}', 'Worker')
    await expect(dialog(page)).toHaveAccessibleName(`${title} · ${copy.importStep_mapping}`)
    await dialog(page).getByRole('button', { name: copy.importValidate, exact: true }).click()
    await expect(state(page)).toHaveAttribute('data-import-state', 'preview', { timeout: 30_000 })
    await expect(dialog(page)).toHaveAccessibleName(`${title} · ${copy.importStep_preview}`)
    expect(writes).toHaveLength(0)
    await expect(dialog(page).getByRole('status').first()).toHaveText(interpolate(copy.importSummary, { total: 5, create: 2, update: 2, unchanged: 1, invalid: 0 }))
    await expect(row(page, 3)).toContainText(`${tag}-before-0`); await expect(row(page, 3)).toContainText(`${tag}-after-a`)
    await dialog(page).getByRole('button', { name: copy.importReview, exact: true }).click()
    await expect(dialog(page)).toHaveAccessibleName(`${title} · ${copy.importStep_confirm}`)
    await dialog(page).getByRole('button', { name: new RegExp(language === 'en' ? '^Import \\d+ records$' : '^Importovat \\d+') }).click()
    await complete(page)
    await expect(dialog(page)).toHaveAccessibleName(`${title} · ${copy.importPhase_completed}`)
    expect(writes.map(item => item.method)).toEqual(['POST', 'POST', 'PATCH', 'PATCH'])
    const after = await db(request), selected = after.worker.filter((item: any) => item.code === tag)
    expect(selected).toHaveLength(5); expect(after.audit_outbox.length - before.audit_outbox.length).toBe(4)
    expect(selected.find((item: any) => item.id === created[2].id).version).toBe(1)
    for (const item of selected) expect(audits(after, item.id).length - audits(before, item.id).length).toBe(item.id === created[2].id ? 0 : 1)
    record('DB', tag, { before: before.worker.filter((item: any) => item.code === tag), after: selected, auditDelta: after.audit_outbox.length - before.audit_outbox.length })
  })
  test(`C2a B06 ${cell} skip-invalid never dispatches invalid rows`, async ({ page, request }) => {
    const tag = `B06-${cell}`; await open(page, language, width); await preview(page, invalidCsv(tag), language)
    await expect(dialog(page).getByRole('button', { name: copy.importReview, exact: true })).toBeDisabled()
    await expect(dialog(page).getByRole('status').first()).toHaveText(interpolate(copy.importSummary, { total: 8, create: 1, update: 0, unchanged: 0, invalid: 7 }))
    for (let n = 2; n <= 8; n++) { await expect(row(page, n)).toContainText(copy.importRow_invalid); await expect(row(page, n)).toContainText(copy.importRecord.replace('{{record}}', String(n)).replace('{{line}}', String(n + 1))) }
    for (const [number, message] of [[2, copy.importError_enum], [3, copy.importError_number], [4, copy.importError_format], [5, copy.importError_required]] as const) await expect(row(page, number)).toContainText(message)
    await expect(row(page, 6)).toContainText(copy.importError_duplicate_id); await expect(row(page, 7)).toContainText(copy.importError_duplicate_id)
    await expect(row(page, 8)).toContainText(copy.importError_unavailable)
    expect(writes).toHaveLength(0)
    await dialog(page).getByRole('checkbox').check(); await commit(page, language); await complete(page)
    expect(writes, 'B06 exactly one valid dispatch').toHaveLength(1); expect(writes[0].body.name).toBe(tag)
    const snapshot = await db(request); expect(snapshot.worker.filter((item: any) => item.name === tag)).toHaveLength(1)
    for (let n = 2; n <= 8; n++) await expect(row(page, n)).toContainText(copy.importRow_excluded)
    await expect(dialog(page).getByRole('status').last()).toHaveText(interpolate(copy.importResultCounts, { created: 1, updated: 0, rejected: 0, unknown: 0, excluded: 7, notAttempted: 0, unchanged: 0, invalid: 0, queued: 0, sending: 0, reviewed: 0 }))
  })
  test(`C2a B12 ${cell} keyboard result CSV and hostile source`, async ({ page, request }) => {
    let xss = false; page.on('dialog', async alert => { xss = true; await alert.dismiss() })
    await open(page, language, width)
    await file(page, `id,name,description\n=c2a-result-${cell},=1+1,<img src=x onerror=alert(1)>-${cell}`, language, 'update')
    await dialog(page).getByRole('button', { name: copy.importValidate, exact: true }).focus(); await page.keyboard.press('Enter')
    await expect(state(page)).toHaveAttribute('data-import-state', 'preview', { timeout: 30_000 })
    await expect(dialog(page).locator('img')).toHaveCount(0)
    await dialog(page).getByRole('button', { name: copy.importReview, exact: true }).focus(); await page.keyboard.press('Enter')
    await dialog(page).getByRole('button', { name: new RegExp(language === 'en' ? '^Import \\d+ records$' : '^Importovat \\d+') }).focus(); await page.keyboard.press('Enter'); await complete(page)
    await expect(dialog(page).getByRole('progressbar', { name: copy.importProgress, exact: true })).toBeVisible()
    await expect(dialog(page).getByRole('list', { name: copy.importRows, exact: true })).toBeVisible()
    const download = page.waitForEvent('download'); await dialog(page).getByRole('button', { name: copy.importDownload, exact: true }).focus(); await page.keyboard.press('Enter')
    const saved = await download; await saved.saveAs(`${output}/B12-${cell}.csv`)
    const csv = readFileSync(`${output}/B12-${cell}.csv`, 'utf8'); expect(csv).toContain('succeeded'); expect(csv).toContain(`"'=c2a-result-${cell}"`); expect(csv).not.toContain('=1+1'); expect(csv).not.toContain('<img'); expect(csv).not.toContain('organization_id'); expect(xss).toBe(false)
    expect((await db(request)).worker.some((item: any) => item.description === `<img src=x onerror=alert(1)>-${cell}`)).toBe(true)
    await geometry(page, `B12-${cell}`)
  })
  for (const scenario of ['validation', 'row-errors', 'partial', 'paused429', 'stopped', 'unknown', 'success'] as const) test(`C2a state ${scenario} ${cell}`, async ({ page }) => {
    await open(page, language, width)
    if (scenario === 'validation') { await file(page, 'name,name\nA,B', language); await expect(dialog(page).getByRole('alert')).toHaveText(`${copy.importError_headers} · ${copy.importErrorLine.replace('{{line}}', '1')}`) }
    else if (scenario === 'row-errors') { await preview(page, invalidCsv(`state-${cell}`), language); await expect(row(page, 2)).toContainText(copy.importRow_invalid) }
    else {
      if (scenario === 'partial') await inject(page, 400, 2)
      if (scenario === 'paused429') await inject(page, 429, 1, '60')
      if (scenario === 'unknown') await page.route('**/api/worker', async intercepted => { const response = await intercepted.fetch(); expect(response.status()).toBe(201); await intercepted.abort('connectionreset') })
      let release: (() => void) | undefined
      if (scenario === 'stopped') { let n = 0; const hold = new Promise<void>(resolve => { release = resolve }); await page.route('**/api/worker', async intercepted => { if (++n === 2) await hold; await intercepted.continue() }) }
      await preview(page, `name\nstate-${scenario}-${cell}-a\nstate-${scenario}-${cell}-b\nstate-${scenario}-${cell}-c`, language, 'create')
      await commit(page, language)
      if (scenario === 'stopped') {
        await expect(row(page, 2)).toContainText(copy.importRow_sending)
        await dialog(page).getByRole('button', { name: copy.importStop, exact: true }).click(); release?.()
        await expect(state(page)).toHaveAttribute('data-import-state', 'stopped'); await expect(row(page, 2)).toContainText(copy.importRow_succeeded); await expect(row(page, 3)).toContainText(copy.importRow_not_attempted)
      } else if (scenario === 'unknown' || scenario === 'paused429') {
        await expect(state(page)).toHaveAttribute('data-import-state', 'paused'); await expect(row(page, 1)).toContainText(scenario === 'unknown' ? copy.importRow_unknown : copy.importRow_pending); if (scenario === 'unknown') await expect(dialog(page).getByRole('button', { name: copy.importRetry, exact: true })).toBeEnabled(); else await expect(dialog(page).getByRole('button', { name: copy.importRetry, exact: true })).toBeDisabled()
      } else { await complete(page); if (scenario === 'partial') await expect(row(page, 2)).toContainText(copy.importRow_rejected) }
    }
    if (scenario === 'stopped') {
      // Row summaries wrap between words: no word of the status line may span two line boxes.
      const broken = await row(page, 3).locator('p').first().evaluate(line => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), words: string[] = []
        for (let node = walker.nextNode(); node; node = walker.nextNode()) for (const match of node.textContent!.matchAll(/\p{L}+/gu)) {
          const range = document.createRange(); range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length)
          if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) words.push(match[0])
        }
        return words
      })
      expect(broken, 'words split across lines').toEqual([])
    }
    // Stress the settled description above the 128px CSS fallback; no layout CSS injection.
    const description = dialog(page).locator('[data-slot="dialog-description"]')
    const settledDescription = await description.textContent()
    const stressedDescription = `${settledDescription} `.repeat(2)
    await description.evaluate((node, text) => { node.textContent = text }, stressedDescription)
    expect(await description.textContent(), 'harness: settled description stress is present').toBe(stressedDescription)
    const receipt = await geometry(page, `state-${scenario}-${cell}`)
    expect(receipt.header.height, 'activation: actual header exceeds fallback').toBeGreaterThan(128)
    expect(receipt.marker).toBe(true)
  })
}

for (const role of ['staff', 'export-reader', 'member']) test(`C2a B04 ${role} URL and direct writes denied`, async ({ page, context, request }) => {
  const before = await db(request)
  await context.setExtraHTTPHeaders({ Authorization: `Bearer list-v2-${role}-session`, 'X-Organization-Id': 'org-a', Origin: origin })
  const metadata = page.waitForResponse(response => new URL(response.url()).pathname === '/o/org-a/console-model')
  await page.goto(`${route}?import=true#import`); await metadata
  await expect(page.locator('main')).not.toContainText(en.loading)
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0); await expect(dialog(page)).toHaveCount(0)
  for (const entity of ['worker', 'team']) for (const method of ['POST', 'PATCH']) {
    const path = `/api/${entity}${method === 'PATCH' ? entity === 'worker' ? '/w002' : '/north' : ''}`
    // crud.ts checks entity permission before parsing POST body / PATCH version.
    // Identical role/admin input reaches validation only for admin and writes no rows.
    const data = method === 'POST' ? { name: null } : { name: 'Forbidden', version: 0 }
    const response = await context.request.fetch(path, { method, data })
    const body = await response.json(), code = body.error
    const admin = await request.fetch(path, { method, data, headers: { Authorization: 'Bearer list-v2-admin-session', 'X-Organization-Id': 'org-a', Origin: origin } })
    const adminBody = await admin.json()
    record('security', `${role}-${entity}-${method}`, { path, data, status: response.status(), code, body, admin: { status: admin.status(), code: adminBody.error, body: adminBody }, source: 'core/src/crud.ts entity permission before bodyValidator / version_required; kernel/registry.ts permission_denied; both methods registered for both entities' })
    expect(code).not.toBe('organization_required')
    expect(response.status()).toBe(403)
    expect(code).toBe('permission_denied')
    expect(admin.status()).toBe(400)
    expect(adminBody.error).toBe(method === 'POST' ? 'validation_error' : 'version_required')
  }
  const after = await db(request); expect(after).toEqual(before); await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveCount(0); await expect(dialog(page)).toHaveCount(0)
})
test('C2a B05 protected fields zero mutations and real server rejection', async ({ page, request }) => {
  const before = await db(request)
  await open(page)
  for (const field of ['organization_id', 'user', 'created_at', 'updated_at']) {
    await file(page, `name,${field}\nInjected,foreign`, 'en', 'create')
    await dialog(page).getByRole('combobox', { name: field, exact: true }).selectOption('')
    await dialog(page).getByRole('button', { name: en.importValidate, exact: true }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText(en.importError_forbidden_field)
    await expect(dialog(page).getByRole('button', { name: en.importReview, exact: true })).toHaveCount(0)
    await expect(dialog(page).getByRole('checkbox')).toHaveCount(0)
    const response = await request.post('/api/worker', { data: { name: 'Injected', [field]: 'foreign' } }); expect([400, 403]).toContain(response.status())
  }
  expect(writes).toHaveLength(0); expect(await db(request)).toEqual(before)
})
test('C2a B07 partial conflict and rejection preserve real successes', async ({ page, request }) => {
  const existing: any[] = []
  for (let n = 0; n < 2; n++) { const response = await request.post('/api/worker', { data: { name: `B07-before-${n}` } }); existing.push(await response.json()) }
  await open(page); await preview(page, `id,name\n${existing[0].id},B07-after-0\n${existing[1].id},B07-after-1\n,B07-rejected\n,B07-created`)
  expect((await request.patch(`/api/worker/${existing[1].id}`, { data: { name: 'B07-competing', version: 1 } })).ok()).toBe(true)
  const before = await db(request); await inject(page, 400, 3)
  await commit(page); await complete(page)
  await expect(row(page, 2)).toContainText(en.importError_version_conflict); await expect(row(page, 3)).toContainText(en.importError_validation_error)
  await expect(row(page, 1)).toContainText(en.importRow_succeeded); await expect(row(page, 4)).toContainText(en.importRow_succeeded)
  const after = await db(request); expect(after.audit_outbox.length - before.audit_outbox.length).toBe(2)
  expect(after.worker.find((item: any) => item.id === existing[1].id).name).toBe('B07-competing')
  expect(after.worker.some((item: any) => item.name === 'B07-rejected')).toBe(false)
  expect(writes).toHaveLength(4); expect(queries.some(query => query.includeTotal)).toBe(true)
})
// Ordered pilot: measure the real 1000-write workload before smaller heavy cells.
for (const count of [1000, 100, 101, 205, 1001]) test(`C2a B08 real ${count} rows 1280 en`, { tag: count === 1000 ? '@instrumented' : [] }, async ({ page, request }) => {
  test.setTimeout(420_000)
  const tag = `B08-${count}`; await open(page)
  const csv = `name,code\n${Array.from({ length: count }, (_, n) => `${tag}-${n},${tag}`).join('\n')}`
  if (count === 1001) { await file(page, csv, 'en', 'create'); await expect(dialog(page).getByRole('alert')).toHaveText(`${en.importError_row_limit} · ${en.importErrorLine.replace('{{line}}', '1002')}`); expect(writes).toHaveLength(0); return }
  const before = await db(request); const started = Date.now(); await preview(page, csv, 'en', 'create')
  await expect(dialog(page).getByRole('status').first()).toContainText(`${count} records`)
  await expect(dialog(page).getByRole('navigation', { name: en.importPages })).toContainText(`1 / ${Math.ceil(count / 25)}`)
  expect(writes).toHaveLength(0); const confirmed = Date.now(); await commit(page); await complete(page)
  const completed = Date.now(), after = await db(request), selected = after.worker.filter((item: any) => item.code === tag)
  expect(writes).toHaveLength(count); expect(writes.every(item => item.method === 'POST')).toBe(true)
  expect(selected).toHaveLength(count); expect(new Set(selected.map((item: any) => item.id)).size).toBe(count)
  expect(after.audit_outbox.length - before.audit_outbox.length).toBe(count)
  expect(after.idempotency_keys.length - before.idempotency_keys.length).toBe(count)
  const dispatches: { at: number; monotonic: number }[] = await page.evaluate(() => (window as any).__c2aDispatches)
  record('pilot', String(count), { count, total_ms: completed - started, commit_ms: completed - confirmed, mutationRequests: writes.length, queryRequests: queries.length, preflightQueries: queries.filter(query => query.where?.id?.in).length, requestCounts, auditDelta: after.audit_outbox.length - before.audit_outbox.length, keysDelta: after.idempotency_keys.length - before.idempotency_keys.length, ids: selected.map((item: any) => item.id), dispatches })
  // The explicitly tagged 1000-row pilot owns the shared-budget measurement.
  if (count === 1000) await importBudget(page, `pilot-${count}`, { 'authority-read': 2, write: count, 'final-refetch': 1 })
  expect(dispatches).toHaveLength(count)
})
for (const count of [101, 205, 1000]) test(`C2a B08 preflight ${count} batches 1280 en`, { tag: '@instrumented' }, async ({ page }) => {
  test.setTimeout(90_000)
  await open(page, 'en', 1280, 'team')
  queries = []; await preview(page, `id,name\n${Array.from({ length: count }, (_, n) => `c2-base-${n},Changed ${n}`).join('\n')}`, 'en', 'update', 60_000)
  const preflight = queries.filter(query => query.entity === 'team' && query.where?.id?.in)
  record('preflight', String(count), preflight)
  await importBudget(page, `preflight-${count}`, { 'preflight-read': Math.ceil(count / 100) })
  expect(preflight, 'batched read query-count oracle').toHaveLength(Math.ceil(count / 100))
  expect(preflight.flatMap(query => query.where.id.in)).toHaveLength(count)
  expect(preflight.every(query => query.limit <= 100 && query.select.join(',') === 'id,version,name')).toBe(true)
  await expect(dialog(page).getByRole('status').first()).toContainText(`Errors 0`); expect(writes).toHaveLength(0)
  const next = dialog(page).getByRole('button', { name: en.nextPage, exact: true })
  for (let pageNumber = 1; pageNumber < Math.ceil(count / 25); pageNumber++) await next.click()
  await expect(row(page, count)).toContainText(`Changed ${count - 1}`); await expect(next).toBeDisabled()
})
test('C2a B09 committed create dropped response same key replay one audit', async ({ page, request }) => {
  await open(page); let dropped = false
  await page.route('**/api/worker', async intercepted => { if (!dropped) { dropped = true; const response = await intercepted.fetch(); expect(response.status()).toBe(201); await intercepted.abort('connectionreset') } else await intercepted.continue() })
  const before = await db(request); await preview(page, 'name,code\nB09-create,B09', 'en', 'create'); await commit(page)
  await expect(state(page)).toHaveAttribute('data-import-state', 'paused'); await expect(row(page, 1)).toContainText(en.importRow_unknown)
  const committed = await db(request); expect(committed.worker.filter((item: any) => item.code === 'B09')).toHaveLength(1)
  await dialog(page).getByRole('button', { name: en.importRetry, exact: true }).click(); await complete(page)
  expect(writes).toHaveLength(2); expect(writes[1].body).toEqual(writes[0].body); expect(writes[1].key).toBe(writes[0].key); expect(writes[0].key).toBeTruthy()
  const after = await db(request); expect(after.worker.length - before.worker.length).toBe(1); expect(after.audit_outbox.length - before.audit_outbox.length).toBe(1); expect(after.idempotency_keys.length - before.idempotency_keys.length).toBe(1)
})
test('C2a B09 PATCH dropped response competing update never promotes version', async ({ page, request }) => {
  const response = await request.post('/api/worker', { data: { name: 'B09-update-before' } }); const existing = await response.json()
  await open(page); await page.route(`**/api/worker/${existing.id}`, async intercepted => { const response = await intercepted.fetch(); expect(response.status()).toBe(200); await intercepted.abort('connectionreset') })
  await preview(page, `id,name\n${existing.id},B09-update-import`); await commit(page); await expect(state(page)).toHaveAttribute('data-import-state', 'paused')
  expect((await request.patch(`/api/worker/${existing.id}`, { data: { name: 'B09-concurrent', version: 2 } })).ok()).toBe(true)
  await dialog(page).getByRole('button', { name: en.importRetry, exact: true }).click()
  await expect(row(page, 1)).toContainText(en.importResolution_needs_review)
  expect(writes).toHaveLength(1); expect(writes[0].body.version).toBe(1)
  const snapshot = await db(request); expect(snapshot.worker.find((item: any) => item.id === existing.id)).toMatchObject({ name: 'B09-concurrent', version: 3 }); expect(audits(snapshot, existing.id)).toHaveLength(3)
})
for (const status of [401, 403]) test(`C2a B10 ${status} no further starts`, async ({ page, request }) => {
  await open(page); await inject(page, status, 2)
  const before = await db(request); await preview(page, `name,code\nB10-${status}-1,B10-${status}\nB10-${status}-2,B10-${status}\nB10-${status}-3,B10-${status}`, 'en', 'create'); await commit(page)
  await expect(dialog(page)).toHaveCount(0); await page.waitForTimeout(600)
  expect(writes).toHaveLength(2); const after = await db(request); expect(after.worker.filter((item: any) => item.code === `B10-${status}`)).toHaveLength(1); expect(after.audit_outbox.length - before.audit_outbox.length).toBe(1)
})
for (const change of ['org-switch', 'logout']) test(`C2a B10 ${change} delayed response no stale plan`, async ({ page, context, request }) => {
  if (change === 'logout') await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-logout-session', 'X-Organization-Id': 'org-a', Origin: origin })
  await open(page); let release: (() => void) | undefined
  const held = new Promise<void>(resolve => { release = resolve }); let arrived: (() => void) | undefined; const started = new Promise<void>(resolve => { arrived = resolve })
  await page.route('**/api/worker', async intercepted => { const response = await intercepted.fetch(); arrived?.(); await held; await intercepted.fulfill({ response }) })
  await preview(page, `name,code\nB10-secret-a,B10-${change}\nB10-secret-b,B10-${change}`, 'en', 'create'); await commit(page); await started
  if (change === 'org-switch') await page.evaluate(() => { history.pushState({}, '', '/o/org-b/e/worker'); dispatchEvent(new PopStateEvent('popstate')) })
  else {
    expect((await context.request.post('/auth/logout', { data: {} })).status()).toBe(204)
    expect((await context.request.get('/me?scope=organization')).status()).toBe(401)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  }
  await expect(dialog(page)).toHaveCount(0).finally(() => release?.()); await page.waitForTimeout(700)
  const after = await db(request), committed = after.worker.filter((item: any) => item.code === `B10-${change}`)
  record('scope-outcome', change, { committed, audits: after.audit_outbox.filter((entry: any) => committed.some((item: any) => JSON.parse(entry.payload).entity_id === item.id)), writes })
  expect(writes).toHaveLength(1); await expect(page.getByText('B10-secret-a', { exact: true })).toHaveCount(0); await expect(page.locator('[data-import-state]')).toHaveCount(0)
  expect(committed).toHaveLength(1)
  await page.unrouteAll({ behavior: 'wait' }); await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-admin-session', 'X-Organization-Id': 'org-a', Origin: origin }); await gotoSDK(page, route); await page.getByRole('button', { name: en.importAction, exact: true }).click(); await expect(state(page)).toHaveAttribute('data-import-state', 'choose'); expect(writes).toHaveLength(1)
})
test('C2a B11 double confirm stop settles in-flight and Retry-After', async ({ page, request }) => {
  await open(page); await inject(page, 429, 2, '2')
  await preview(page, 'name,code\nB11-a,B11\nB11-b,B11\nB11-c,B11', 'en', 'create')
  await dialog(page).getByRole('button', { name: en.importReview, exact: true }).click()
  await dialog(page).getByRole('button', { name: /^Import \d+ records$/ }).evaluate(node => { (node as HTMLButtonElement).click(); (node as HTMLButtonElement).click() })
  await expect(state(page)).toHaveAttribute('data-import-state', 'paused'); expect(writes).toHaveLength(2)
  await dialog(page).getByRole('button', { name: en.importRetry, exact: true }).click(); await complete(page)
  expect(writes).toHaveLength(4); expect(writes[2].at - writes[1].at).toBeGreaterThanOrEqual(2000)
  expect(writes[2].key).toBe(writes[1].key); expect(new Set(writes.map(item => item.key)).size).toBe(3)
  const snapshot = await db(request); expect(snapshot.worker.filter((item: any) => item.code === 'B11')).toHaveLength(3)
})
test('C2a B13 filtered list display selection saved view and export preserved', async ({ page, request }) => {
  const seeded = await request.post('/api/worker', { data: { name: 'B13-visible-seed', code: 'B13-seed' } }); expect(seeded.status()).toBe(201); const seed = await seeded.json()
  await gotoSDK(page, route)
  const search = page.getByRole('searchbox', { name: en.search, exact: true }); await search.fill('B13-visible')
  await expect(page.getByRole('link', { name: 'B13-visible-seed', exact: true })).toBeVisible()
  const viewTrigger = page.getByRole('button', { name: en.listView, exact: true })
  await viewTrigger.click(); await dialog(page).getByRole('checkbox', { name: 'Code', exact: true }).uncheck(); await page.keyboard.press('Escape')
  await viewTrigger.click(); await dialog(page).getByRole('group', { name: en.savedViewsHeading, exact: true }).getByRole('button', { name: en.savedViewsSaveNew, exact: true }).click()
  await page.getByRole('textbox', { name: en.savedViewsName, exact: true }).fill('C2a B13 view')
  await page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: en.savedViewsName, exact: true }) }).getByRole('button', { name: en.savedViewsConfirm, exact: true }).click()
  await page.getByRole('checkbox', { name: `Select row ${seed.id}`, exact: true }).check()
  const url = page.url(), preferences = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('workbase:list-prefs:') || key.startsWith('workbase:saved-views:')))
  await page.getByRole('button', { name: en.importAction, exact: true }).click()
  await preview(page, 'name,code\nB13-visible,B13\nB13-hidden,B13', 'en', 'create'); await commit(page); await complete(page)
  await dialog(page).locator('[data-slot="mutation-footer"]').getByRole('button', { name: en.close, exact: true }).click(); await expect(search).toHaveValue('B13-visible'); expect(page.url()).toBe(url)
  await expect(page.getByRole('link', { name: 'B13-visible', exact: true })).toBeVisible(); await expect(page.getByRole('link', { name: 'B13-hidden', exact: true })).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: /Code/ })).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: `Select row ${seed.id}`, exact: true })).toBeChecked()
  expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('workbase:list-prefs:') || key.startsWith('workbase:saved-views:')))).toEqual(preferences)
  await viewTrigger.click(); await expect(dialog(page).getByRole('button', { name: 'C2a B13 view', exact: true })).toHaveAttribute('aria-pressed', 'true'); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: en.listExport, exact: true }).click()
  const downloading = page.waitForEvent('download'); await page.getByRole('menuitem', { name: en.listExportCsv, exact: true }).click()
  await (await downloading).saveAs(`${output}/B13-export.csv`)
  const exported = readFileSync(`${output}/B13-export.csv`, 'utf8'); expect(exported).toContain('B13-visible-seed'); expect(exported).toContain('B13-visible'); expect(exported).not.toContain('B13-hidden')
  const csvLines = exported.replace(/^\uFEFF/, '').split('\r\n'), nameIndex = csvLines[0].split(',').indexOf('Name'); expect(csvLines).toHaveLength(3); expect(nameIndex).toBeGreaterThanOrEqual(0); expect(csvLines.slice(1).map(line => line.split(',')[nameIndex]).sort()).toEqual(['B13-visible', 'B13-visible-seed'])
  expect((await db(request)).worker.filter((item: any) => item.code === 'B13')).toHaveLength(2)
})

test('C2a B03 I01 team browser create update and audit 1280 en', async ({ page, request }) => {
  const before = await db(request)
  await open(page, 'en', 1280, 'team'); await preview(page, 'id,name\n,C2a-new-team\nnorth,C2a-updated-north')
  expect(writes).toHaveLength(0); await commit(page); await complete(page)
  expect(writes.map(item => [item.path, item.method])).toEqual([['/api/team', 'POST'], ['/api/team/north', 'PATCH']])
  const after = await db(request); expect(after.team.find((item: any) => item.id === 'north')).toMatchObject({ name: 'C2a-updated-north', version: 2 }); expect(after.team.filter((item: any) => item.name === 'C2a-new-team')).toHaveLength(1)
  expect(after.audit_outbox.length - before.audit_outbox.length).toBe(2)
})
for (const language of ['en', 'cs'] as const) for (const width of widths) test(`C2a B10 small scope ${language}-${width}`, async ({ page }) => {
  await open(page, language, width); await preview(page, 'name\nC2a-private-before-scope', language, 'create')
  await page.evaluate(() => { history.pushState({}, '', '/o/org-b/e/worker'); dispatchEvent(new PopStateEvent('popstate')) })
  await expect(dialog(page)).toHaveCount(0); await expect(page.locator('[data-import-state]')).toHaveCount(0); await expect(page.getByText('C2a-private-before-scope', { exact: true })).toHaveCount(0)
  expect(writes).toHaveLength(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('C2a B05 metadata readOnly computed hidden and absent masks stay forbidden', async ({ page }) => {
  // Controlled metadata negative case; server authority is tested separately above.
  await page.route('**/o/org-a/console-model', async intercepted => {
    const response = await intercepted.fetch({ maxRetries: 1 }), document = await response.json()
    document.model.entities.worker.fields.code.readOnly = true
    document.model.entities.worker.fields.amount.ui = { hidden: true }
    document.model.entities.worker.fields.due_on.readOnly = true
    document.model.entities.worker.fields.due_on.computed = 'synthetic computed projection'
    document.capabilities.entities.worker.writable = document.capabilities.entities.worker.writable.filter((field: string) => field !== 'description')
    await intercepted.fulfill({ response, json: document })
  })
  await open(page)
  for (const field of ['code', 'amount', 'due_on', 'description']) {
    await file(page, `name,${field}\nMetadata blocked,synthetic`, 'en', 'create')
    await dialog(page).getByRole('combobox', { name: field, exact: true }).selectOption('')
    await dialog(page).getByRole('button', { name: en.importValidate, exact: true }).click()
    await expect(dialog(page).getByRole('alert')).toHaveText(en.importError_forbidden_field)
    await expect(dialog(page).getByRole('button', { name: en.importReview, exact: true })).toHaveCount(0)
  }
  expect(writes).toHaveLength(0)
})
