import { execFileSync } from 'node:child_process'
const provenanceSHA = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
import { test, expect, type Page, type Locator, type CDPSession } from '@playwright/test'
import setup from './runtime/setup'
let fieldLabels: Record<string, Record<string, string>>
const fieldCaption = (field: string, language = 'en') => fieldLabels[language][`field_${field}_worker`]
import { observePreview500, assertNoPreview500 } from './list-v2-http'
import { observeSDKStylesheet, sdkStylesheetReady, gotoSDK, reloadSDK } from './list-v2-readiness'
import { layoutDiagnostics, attachLayoutDiagnostics } from './list-v2-layout-diagnostics'
import { workers, expectedRows, expectedCounts, type Selection } from './runtime/list-v2-data'
import { capture, captureSDK, provenance, result, record, output } from './list-v2-evidence'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

let observations: unknown[] = []
let stop: (() => Promise<void>) | undefined
const route = '/o/org-a/e/worker'
const labels: Record<string, string> = { all: 'All workers', active: 'Active workers', inactive: 'Inactive workers', empty: 'Empty workers', invited: 'Pending invitations' }
test.beforeAll(async ({ browser }) => { stop = await setup({ worker: 'list-v2-worker.ts', seed: 'list-v2-seed.ts' }); provenance(browser.version()) })
test.afterAll(async () => { await stop?.() })
// wrangler dev closes idle connections after 5 s, so a request can reuse a socket that is just closing
// ("socket hang up"). maxRetries repeats a read once, and only on ECONNRESET. Intercepted
// reads (route.fetch) need it too: the handler otherwise throws and the page keeps its previous rows.
test.beforeEach(async ({ context, page }) => { fieldLabels = (await (await context.request.get('/o/org-a/console-model', { maxRetries: 1 })).json()).model.enumLabels; observations = []; observeSDKStylesheet(page); observePreview500(context); page.on('response', response => { if (new URL(response.url()).pathname === '/query') void response.json().then(body => observations.push({ kind: 'query', request: response.request().postDataJSON(), status: response.status(), response: body })).catch(() => {}) }); await context.addInitScript(() => localStorage.setItem('console-language', 'en')) })
test.afterEach(async ({ page, context }, info) => { observations.push({ kind: 'final', url: page.url(), ids: await ids(page).catch(() => []), footer: await footer(page).textContent({ timeout: 250 }).catch(() => null), tabs: await list(page).locator('[data-list-slot="tabs"]').textContent({ timeout: 250 }).catch(() => null) }); record('functionalEvidence', info.title, observations); try { await waitForMeHandlers(page); await assertNoPreview500(context, info); result(info) } catch (error) { result(info, error); throw error } })
const list = (page: Page) => page.locator('[data-slot="list-page"]')
const footer = (page: Page) => list(page).locator('footer')
const panel = (page: Page) => page.getByRole('group', { name: en.sortAndFilter, exact: true })
const savedTrigger = (page: Page) => page.getByRole('button', { name: en.listView, exact: true })
const savedMenu = (page: Page) => page.getByRole('dialog', { name: en.listView, exact: true })
// V1 = application with saved views (Catalogue body); V2 = without saved views (ColumnsView body).
const variants = ['V1', 'V2'] as const
type Variant = typeof variants[number]
// Pages whose /me handler cleanup must wait for: closing the context disposes a fetched response.
const meRouted = new WeakSet<Page>()
async function waitForMeHandlers(page: Page) {
  if (meRouted.has(page)) await page.unrouteAll({ behavior: 'wait' })
}
// Lets the regression test delay the real handler and read how it ended.
type MeProbe = { routed: () => void; held: () => Promise<void>; ended: (error?: unknown) => void }
async function applyVariant(page: Page, variant: Variant, probe?: MeProbe) {
  if (variant === 'V1') return
  meRouted.add(page)
  // No organization membership -> no saved-views scope: the real application renders the ColumnsView body.
  await page.route(/\/me(\?|$)/, intercepted => {
    probe?.routed()
    const handled = (async () => {
      const response = await intercepted.fetch({ maxRetries: 1 }); await probe?.held(); const body = await response.json()
      await intercepted.fulfill({ response, json: { ...body, memberships: [] } })
    })()
    return probe ? handled.then(() => probe.ended(), probe.ended) : handled
  })
}
async function expectIdentity(menu: Locator, copy: typeof en, variant: Variant, info: { attach: (name: string, options: { body: string; contentType: string }) => Promise<void> }) {
  const identity = {
    variant,
    savedViewsGroup: await menu.getByRole('group', { name: copy.savedViewsHeading, exact: true }).count(),
    saveNew: await menu.getByRole('button', { name: copy.savedViewsSaveNew, exact: true }).count(),
    apply: await menu.getByRole('button', { name: copy.savedViewsApplyView, exact: true }).count(),
    columnsRegion: await menu.getByRole('region', { name: copy.listDisplayHeading, exact: true }).count(),
    scrollBodies: await menu.locator('[data-list-view-scroll]').count(),
  }
  await info.attach(`dom-identity-${variant}.json`, { body: JSON.stringify(identity), contentType: 'application/json' })
  expect(identity).toEqual({ variant, savedViewsGroup: variant === 'V1' ? 1 : 0, saveNew: variant === 'V1' ? 1 : 0, apply: variant === 'V1' ? 1 : 0, columnsRegion: 1, scrollBodies: 1 })
}
async function settled(page: Page) {
  await sdkStylesheetReady(page)
  await expect(list(page)).toBeVisible()
  // /health answers before the Worker has served a query. On a busy runner the first page of a
  // run then fills its access cells for more than the default 5 s; this waits, it measures nothing.
  for (const copy of [en, cs]) {
    await expect(list(page).getByText(copy.loading, { exact: true })).toHaveCount(0, { timeout: 20_000 })
    await expect(list(page).getByText(copy.rowAccessRefreshing, { exact: true })).toHaveCount(0, { timeout: 20_000 })
  }
  await expect(footer(page).locator('[data-list-range]')).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready })
}
async function ids(page: Page) {
  return page.locator(`table a[href^="${route}/"]`).evaluateAll(links => links.map(link => decodeURIComponent(new URL((link as HTMLAnchorElement).href).pathname.split('/').at(-1)!)))
}
async function rows(page: Page, selection: Selection = {}, offset = 0, limit = 10) {
  const expected = expectedRows(selection)
  try { await expect.poll(() => ids(page), { message: `seed IDs ${JSON.stringify({ selection, offset, limit })}` }).toEqual(expected.slice(offset, offset + limit).map(row => row.id)) } finally { observations.push({ kind: 'rows', selection, offset, limit, expectedIds: expected.slice(offset, offset + limit).map(row => row.id), observedIds: await ids(page), expectedTotal: expected.length, observedRange: await footer(page).locator('[data-list-range]').textContent() }) }
  await expect(footer(page).locator('[data-list-range]')).toHaveText(en.listRangeTotal.replace('{{start}}', String(expected.length ? offset + 1 : 0)).replace('{{end}}', String(Math.min(offset + limit, expected.length))).replace('{{total}}', String(expected.length)))
}
async function counts(page: Page, selection: Selection = {}) {
  observations.push({ kind: 'counts', selection, expected: expectedCounts(selection), observed: await page.getByRole('group', { name: en.listViews }).textContent() })
  for (const [view, count] of Object.entries(expectedCounts(selection))) await expect(page.getByRole('group', { name: en.listViews }).getByRole('button', { name: new RegExp(`^${labels[view]}`) })).toHaveText(`${labels[view]}${count}`)
  if (selection.actor === 'staff') await expect(page.getByRole('button', { name: /^Pending invitations/ })).toHaveCount(0)
}
async function tab(page: Page, view: string) { await page.getByRole('group', { name: en.listViews }).getByRole('button', { name: new RegExp(`^${labels[view]}`) }).click() }
// DOM visibility does not prove intersection with a clipped table's visible area.
async function insideViewport(locator: Locator, check = expect) {
  await check(locator).toBeVisible()
  const geometry = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect()
    const clips = [document.documentElement.getBoundingClientRect(), ...Array.from((function* () { for (let parent = element.parentElement; parent; parent = parent.parentElement) yield parent })()).filter(parent => /auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowX)).map(parent => parent.getBoundingClientRect())]
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, clipLeft: Math.max(0, ...clips.map(clip => clip.left)), clipRight: Math.min(innerWidth, ...clips.map(clip => clip.right)), height: innerHeight }
  })
  observations.push({ kind: 'viewport-intersection', geometry })
  check(geometry.left).toBeGreaterThanOrEqual(geometry.clipLeft)
  check(geometry.right).toBeLessThanOrEqual(geometry.clipRight)
  check(geometry.top).toBeGreaterThanOrEqual(0)
  check(geometry.bottom).toBeLessThanOrEqual(geometry.height)
}
async function atScrollStart(page: Page) {
  await expect.poll(() => list(page).locator('[data-slot="table-container"]').evaluate(element => element.scrollLeft)).toBe(0)
}
async function openPanel(page: Page) { await page.getByRole('button', { name: en.sortAndFilter, exact: true }).click(); await expect(panel(page)).toBeVisible() }
async function chooseTeam(page: Page, name: string) { await page.getByRole('combobox', { name: 'Team', exact: true }).click(); await page.getByRole('option', { name, exact: true }).click() }
async function save(page: Page, name: string) {
  await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsSaveNew, exact: true }).click()
  await page.getByRole('textbox', { name: en.savedViewsName, exact: true }).fill(name)
  await page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: en.savedViewsName, exact: true }) }).getByRole('button', { name: en.savedViewsConfirm, exact: true }).click()
  await expect(savedTrigger(page)).toHaveAccessibleName(en.listView)
  await savedTrigger(page).click()
  await expect(savedMenu(page).getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
}
test('Q2: display preferences survive reload without changing queries, counts, URL or personal views', async ({ page }) => {
  const requests: unknown[] = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/query') requests.push(request.postDataJSON()) })
  await gotoSDK(page, route); await settled(page)
  await rows(page); await counts(page)
  const url = page.url(), before = structuredClone(requests), summary = await footer(page).textContent(), tabs = await list(page).locator('[data-list-slot="tabs"]').textContent()
  const table = list(page).locator('[data-slot="data-table"]')
  await page.getByRole('button', { name: en.listView, exact: true }).click()
  const display = page.getByRole('dialog', { name: en.listView })
  await expect(display.getByRole('checkbox', { name: 'Name', exact: true })).toHaveCount(0)
  await display.getByRole('checkbox', { name: 'Code', exact: true }).click()
  await display.getByRole('checkbox', { name: en.listDisplayCompact, exact: true }).click()
  await expect(table).toHaveAttribute('data-list-density', 'compact')
  await page.keyboard.press('Escape')
  await expect(table.getByRole('columnheader', { name: /Code/ })).toHaveCount(0)
  await expect(table.getByRole('columnheader', { name: /Name/ })).toHaveCount(1)
  expect(requests).toEqual(before); expect(page.url()).toBe(url)
  expect(await footer(page).textContent()).toBe(summary)
  expect(await list(page).locator('[data-list-slot="tabs"]').textContent()).toBe(tabs)
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('workbase:saved-views:')))).toEqual([])
  await reloadSDK(page); await settled(page); await rows(page); await counts(page)
  await expect(table).toHaveAttribute('data-list-density', 'compact')
  await expect(table.getByRole('columnheader', { name: /Code/ })).toHaveCount(0)
  expect(page.url()).toBe(url)
  expect(await footer(page).textContent()).toBe(summary)
  expect(await list(page).locator('[data-list-slot="tabs"]').textContent()).toBe(tabs)
  await page.getByRole('button', { name: en.listView, exact: true }).click()
  await display.getByRole('button', { name: en.listDisplayReset, exact: true }).click()
  await expect(display).toBeHidden()
  await expect(page.getByRole('button', { name: en.listView, exact: true })).toBeFocused()
  await expect(table).toHaveAttribute('data-list-density', 'comfortable')
  await expect(table.getByRole('columnheader', { name: /Code/ })).toHaveCount(1)
  expect(await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('workbase:list-prefs:')).map(([, value]) => JSON.parse(value).density))).toEqual(['default'])
})

const scenarios = ['populated-admin', 'populated-restricted-staff', 'expanded-filters', 'view-menu', 'access-menu', 'personal-views', 'empty', 'error', 'loading'] as const
for (const language of ['en', 'cs'] as const) {
  const copy = language === 'cs' ? cs : en
  for (const width of [1440, 1280, 900, 390]) test(`footer: ${language} rows-per-page selector in page controls at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route); await settled(page)
    const footer = list(page).locator('footer.list-page-footer')
    const select = footer.locator('[data-list-page-controls] select')
    await expect(select).toBeVisible()
    await expect(footer.locator('[data-list-page-summary] select')).toHaveCount(0)
    expect(await select.evaluate(element => !!element.closest('[data-list-page-controls]')?.querySelector('[data-list-paging]'))).toBe(true)
    const box = (await select.boundingBox())!
    const counter = (await footer.locator('[data-list-range]').boundingBox())!
    const prev = (await footer.getByRole('button', { name: copy.previousPage, exact: true }).boundingBox())!
    const next = (await footer.getByRole('button', { name: copy.nextPage, exact: true }).boundingBox())!
    const contentRight = await footer.evaluate(element => element.getBoundingClientRect().right - parseFloat(getComputedStyle(element).paddingRight))
    expect(box.x + box.width, 'selector precedes previous').toBeLessThanOrEqual(prev.x + 1)
    if (width >= 1280) {
      expect(box.x, 'selector right of counter').toBeGreaterThan(counter.x + counter.width)
    } else {
      expect(counter.y + counter.height, 'counter line above controls row').toBeLessThanOrEqual(Math.min(box.y, prev.y) + 1)
      expect(Math.abs(box.y + box.height / 2 - (prev.y + prev.height / 2)), 'selector and previous share a row').toBeLessThan(8)
    }
    const region = (await footer.locator('[data-list-page-controls]').boundingBox())!
    expect(Math.abs(region.x + region.width - contentRight), 'pagination region right edge within 1px of content box').toBeLessThanOrEqual(1)
    const gap = contentRight - (next.x + next.width)
    expect(gap, `Next page overflow (contentRight - next right = ${gap})`).toBeGreaterThanOrEqual(-1)
    expect(gap, 'Next page within 8px of content right').toBeLessThanOrEqual(8)
  })
  for (const width of [1440, 1280, 900, 390]) test(`R294: ${language} toolbar wraps by available space at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route); await settled(page)
    const toolbar = list(page).locator('[data-list-slot="toolbar"]')
    const search = toolbar.getByRole('searchbox', { name: copy.search, exact: true })
    const filters = toolbar.getByRole('button', { name: copy.sortAndFilter, exact: true })
    // Locate the existing trigger by semantics, independent of its text/icon presentation.
    const saved = toolbar.getByRole('button', { name: copy.listView, exact: true })
    const columns = toolbar.getByRole('button', { name: copy.listView, exact: true })
    const searchBox = (await search.boundingBox())!
    const filterBox = (await filters.boundingBox())!
    const savedBox = (await saved.boundingBox())!
    const columnsBox = (await columns.boundingBox())!
    if (width >= 1280) {
      expect(searchBox.y, 'desktop controls share one row').toBe(filterBox.y)
      expect(filterBox.y, 'Filters and Saved views share the row').toBe(savedBox.y)
      expect(filterBox.y, 'Filters and Columns share the row').toBe(columnsBox.y)
      expect(filterBox.x + filterBox.width, 'filter and view actions do not overlap').toBeLessThanOrEqual(savedBox.x)
    }
    expect(await toolbar.evaluate(node => node.scrollWidth <= node.clientWidth), 'toolbar has no horizontal overflow').toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'page has no horizontal overflow').toBe(true)
    const controls = await toolbar.locator('input, select, button').evaluateAll(nodes => nodes.map(node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }).filter(bounds => bounds.width > 0 && bounds.height > 0))
    const toolbarBox = (await toolbar.boundingBox())!
    for (const [index, control] of controls.entries()) {
      expect(control.x, 'control stays inside toolbar left edge').toBeGreaterThanOrEqual(toolbarBox.x)
      expect(control.x + control.width, 'control stays inside toolbar right edge').toBeLessThanOrEqual(toolbarBox.x + toolbarBox.width)
      for (const other of controls.slice(index + 1)) {
        expect(control.x + control.width <= other.x || other.x + other.width <= control.x || control.y + control.height <= other.y || other.y + other.height <= control.y, 'toolbar controls do not overlap').toBe(true)
      }
    }
    observations.push({ kind: 'toolbar-layout', language, width, searchBox, filterBox, savedBox, columnsBox, controls })
  })
  test(`R4: ${language} toolbar relation filter visibly identifies its configured label`, async ({ page }) => {
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route); await settled(page)
    const team = page.getByRole('combobox', { name: 'Team', exact: true })
    await expect(team).toBeVisible()
    await expect(team).toHaveValue('')
    await expect(team).toHaveAttribute('placeholder', 'Team')
  })
  for (const width of [767, 768, 800, 849, 850, 900, 1024]) test(`R1: ${language} shell navigation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route); await settled(page)
    const gap = page.locator('[data-slot="sidebar-gap"]')
    if (width >= 850) {
      await expect(page.locator('[data-slot="sidebar-container"]')).toBeVisible()
      expect(await gap.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(0)
      return
    }
    await expect(gap).toHaveCount(0)
    expect((await page.locator('main').boundingBox())!.width).toBe(width)
    const toolbar = list(page).locator('[data-list-slot="toolbar"]')
    const search = toolbar.getByRole('searchbox', { name: copy.search, exact: true })
    const geometry = await toolbar.evaluate(element => {
      const style = getComputedStyle(element)
      return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    })
    if (width <= 800) expect((await search.boundingBox())!.width).toBe(geometry)
    else expect((await search.boundingBox())!.width).toBeLessThanOrEqual(geometry)
    const trigger = page.getByRole('button', { name: copy.openNavigation, exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('navigation')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).not.toBeVisible()
    await expect(trigger).toBeFocused()
  })
}
for (const width of [1440, 390]) for (const scenario of scenarios) test(`capture ${width} ${scenario}`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 900 })
  if (scenario === 'populated-restricted-staff') await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-staff-session' })
  let release: (() => void) | undefined
  if (scenario === 'error' || scenario === 'loading') {
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route('**/query', async intercepted => {
      const query = intercepted.request().postDataJSON()
      if (query.entity !== 'worker' || !query.includeTotal) return intercepted.continue()
      if (scenario === 'loading') await hold
      await intercepted.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"list_v2_injected_failure"}' })
    })
  }
  try {
    await gotoSDK(page, route)
    if (scenario === 'loading') { await expect(list(page).locator('[aria-busy="true"]')).toBeVisible(); await expect(footer(page).locator('[data-list-range]')).toHaveCount(0); await expect(list(page).locator('[data-list-slot="tabs"] .tabular-nums')).toHaveCount(0) }
    else if (scenario === 'error') { await expect(list(page).getByText(en.requestFailed, { exact: true }).first()).toBeVisible(); await expect(footer(page).locator('[data-list-range]')).toHaveCount(0); await expect(list(page).locator('[data-list-slot="tabs"] .tabular-nums')).toHaveCount(0) }
    else {
      await settled(page)
      if (scenario !== 'populated-restricted-staff') { await expect(page.getByRole('button', { name: new RegExp(en.rowAccessActions) })).toHaveCount(10); await expect(page.getByText(en.rowAccessRefreshing, { exact: true })).toHaveCount(0) }
      if (scenario === 'populated-restricted-staff') { await rows(page, { actor: 'staff' }); await expect(page.getByRole('button', { name: new RegExp(en.rowAccessActions) })).toHaveCount(0) }
      if (scenario === 'expanded-filters') { await openPanel(page); await panel(page).getByRole('group', { name: 'Amount', exact: true }).getByLabel(en.filterFrom, { exact: true }).fill('430'); await panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox').fill('Worker 04') }
      if (scenario === 'view-menu') await page.getByRole('button', { name: en.listView, exact: true }).click()
      if (scenario === 'access-menu') await page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Worker 002', exact: true }) }).getByRole('button', { name: new RegExp(en.rowAccessActions) }).click()
      if (scenario === 'personal-views') { await save(page, 'Acceptance personal view'); await savedTrigger(page).click() }
      if (scenario === 'empty') { await tab(page, 'empty'); await rows(page, { view: 'empty' }) }
    }
    const reference = ['empty', 'error', 'loading', 'personal-views', 'view-menu', 'populated-restricted-staff'].includes(scenario) ? 'workbase-workers-reference.html' : scenario === 'expanded-filters' ? 'workers-expanded-filters.jpg' : scenario === 'access-menu' ? 'workers-reference-access-menu.jpg' : width === 390 ? 'workers-reference-mobile.jpg' : 'workers-reference-desktop.jpg'
    await capture(page, scenario, reference, scenario === 'loading' ? 'Hold POST /query worker includeTotal until after capture; release as synthetic HTTP 503 in finally' : scenario === 'error' ? 'Fulfill POST /query worker includeTotal with HTTP 503 list_v2_injected_failure' : undefined)
  } finally { release?.(); await page.unrouteAll({ behavior: 'wait' }) }
})

test('paging: exact total, next, previous, last and page-size reset', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await rows(page); await counts(page)
  await footer(page).getByRole('button', { name: en.nextPage, exact: true }).click(); await rows(page, {}, 10)
  await footer(page).getByRole('button', { name: en.previousPage, exact: true }).click(); await rows(page)
  await footer(page).getByRole('button', { name: '5', exact: true }).click(); await rows(page, {}, 40)
  await expect(footer(page).getByRole('button', { name: en.nextPage, exact: true })).toBeDisabled()
  await footer(page).getByRole('combobox', { name: en.rowsPerPage, exact: true }).selectOption('20'); await rows(page, {}, 0, 20)
})

test('G1: desktop access controls are reachable beside separate Actions without horizontal scrolling or coverage', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await rows(page); await atScrollStart(page)
  // Exercise the original fitting layout through real display preferences.
  await page.getByRole('button', { name: en.listView, exact: true }).click()
  const display = page.getByRole('dialog', { name: en.listView })
  for (const name of ['Amount', 'Due on', fieldCaption('approved'), 'Description']) await display.getByRole('checkbox', { name, exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(display).toBeHidden()
  const headers = list(page).getByRole('columnheader')
  await expect(headers).toHaveCount(7)
  for (const header of await headers.all()) await insideViewport(header)
  const accessHeader = list(page).getByRole('columnheader', { name: en.rowAccess, exact: true })
  const actionsHeader = list(page).getByRole('columnheader', { name: en.actions, exact: true })
  const access = await accessHeader.boundingBox(); const actions = await actionsHeader.boundingBox()
  expect(access!.x + access!.width).toBeLessThanOrEqual(actions!.x + 1)
  const buttons = page.getByRole('button', { name: new RegExp(en.rowAccessActions) })
  await expect(buttons).toHaveCount(10)
  for (const button of await buttons.all()) {
    // A1's approved 66px rows extend below the fold; prove each control is
    // reachable without horizontal scrolling and remains uncovered by Actions.
    await button.scrollIntoViewIfNeeded()
    await atScrollStart(page)
    await insideViewport(button)
    const bounds = (await button.boundingBox())!
    const actionsCell = (await button.locator('xpath=ancestor::tr').locator('td').last().boundingBox())!
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(actionsCell.x)
    expect(await button.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return [rect.left + 1, rect.right - 1].every(x => element.contains(document.elementFromPoint(x, rect.top + rect.height / 2)))
    })).toBe(true)
  }
  await atScrollStart(page)
})

for (const state of ['empty', 'error'] as const) test(`G2: mobile ${state} message stays in the viewport at scrollLeft zero`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  if (state === 'error') await page.route('**/query', intercepted => {
    const query = intercepted.request().postDataJSON()
    return query.entity === 'worker' && query.includeTotal ? intercepted.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"list_v2_injected_failure"}' }) : intercepted.continue()
  })
  await gotoSDK(page, route)
  if (state === 'empty') { await settled(page); await tab(page, 'empty'); await rows(page, { view: 'empty' }) }
  // D s3 cda97da (#357): configured views have contextual empty copy.
  const message = list(page).getByText(state === 'empty' ? en.listS3EmptyViewHeading : en.requestFailed, { exact: true }).first()
  await expect(message).toBeVisible(); await atScrollStart(page); await insideViewport(message); await atScrollStart(page)
  if (state === 'empty') await insideViewport(list(page).getByText(en.listS3EmptyViewHelp, { exact: true }))
  if (state === 'error') {
    await insideViewport(list(page).getByRole('alert'))
    await insideViewport(list(page).getByText(en.listRequestFailedDescription, { exact: true }))
    await insideViewport(list(page).getByRole('button', { name: en.listRetry, exact: true }))
    await atScrollStart(page)
  }
})

test('G3: in-panel retry repeats the failed query and preserves committed settings and page', async ({ page }) => {
  await gotoSDK(page, route); await settled(page)
  await page.getByRole('searchbox', { name: en.search, exact: true }).fill('Worker')
  await expect.poll(() => new URL(page.url()).searchParams.get('search')).toBe('Worker')
  await rows(page, { search: 'Worker' }); await tab(page, 'inactive'); await rows(page, { view: 'inactive', search: 'Worker' })
  await expect(footer(page).getByRole('button', { name: '2', exact: true })).toBeEnabled()
  let failing = true
  const queries: unknown[] = []
  await page.route('**/query', intercepted => {
    const query = intercepted.request().postDataJSON()
    if (query.entity !== 'worker' || !query.includeTotal) return intercepted.continue()
    queries.push(query)
    return failing ? intercepted.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"list_v2_injected_failure"}' }) : intercepted.continue()
  })
  await footer(page).getByRole('button', { name: '2', exact: true }).click()
  const alert = list(page).getByRole('alert')
  await expect.soft(alert.getByText(en.requestFailed, { exact: true })).toHaveCount(1)
  await expect.soft(alert).toContainText('Your list settings are preserved.')
  const retry = alert.getByRole('button', { name: 'Try again', exact: true })
  await expect(retry).toBeVisible(); await insideViewport(retry)
  const failedUrl = page.url(); expect(new URL(failedUrl).searchParams.get('page')).toBe('2')
  expect(queries).toHaveLength(1)
  failing = false; await retry.click()
  await rows(page, { view: 'inactive', search: 'Worker' }, 10); await counts(page, { view: 'inactive', search: 'Worker' })
  expect(queries).toHaveLength(2); expect(queries[1]).toEqual(queries[0]); expect(page.url()).toBe(failedUrl)
  await expect(page.getByRole('searchbox', { name: en.search, exact: true })).toHaveValue('Worker')
  await expect(page.getByRole('group', { name: en.listViews }).getByRole('button', { name: /^Inactive workers/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(alert).toHaveCount(0)
})

test('tab counts replace only the view under search, relation filter and restricted grants', async ({ page, context }) => {
  await gotoSDK(page, route); await settled(page)
  for (const view of Object.keys(labels)) { await tab(page, view); await rows(page, { view }); await counts(page) }
  await tab(page, 'all'); await page.getByRole('searchbox', { name: en.search, exact: true }).fill('Worker 04')
  await rows(page, { search: 'Worker 04' }); await counts(page, { search: 'Worker 04' })
  await chooseTeam(page, 'North team'); await rows(page, { search: 'Worker 04', team: 'north' }); await counts(page, { search: 'Worker 04', team: 'north' })
  await page.getByRole('searchbox', { name: en.search, exact: true }).fill('no-such-seeded-worker'); await rows(page, { search: 'no-such-seeded-worker', team: 'north' }); await counts(page, { search: 'no-such-seeded-worker', team: 'north' })
  await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-staff-session' }); await gotoSDK(page, route); await settled(page)
  await rows(page, { actor: 'staff' }); await counts(page, { actor: 'staff' })
  await page.getByRole('searchbox', { name: en.search, exact: true }).fill('Worker 04'); await rows(page, { actor: 'staff', search: 'Worker 04' }); await counts(page, { actor: 'staff', search: 'Worker 04' })
  await chooseTeam(page, 'South team'); await rows(page, { actor: 'staff', search: 'Worker 04', team: 'south' }); await counts(page, { actor: 'staff', search: 'Worker 04', team: 'south' })
})

test('panel: staged rows/counts/URL, Cancel discard, Apply once and reset page', async ({ page }) => {
  const requests: unknown[] = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/query') { const q = request.postDataJSON(); if (q.entity === 'worker' && q.includeTotal) requests.push(q) } })
  await gotoSDK(page, route); await settled(page); await footer(page).getByRole('button', { name: '3', exact: true }).click(); await rows(page, {}, 20)
  const url = page.url(); const before = requests.length
  await openPanel(page); await panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox').fill('Worker 04'); await panel(page).getByRole('group', { name: 'Amount', exact: true }).getByLabel(en.filterFrom, { exact: true }).fill('430')
  await rows(page, {}, 20); await counts(page); expect(page.url()).toBe(url); expect(requests).toHaveLength(before)
  await panel(page).getByRole('button', { name: en.cancel, exact: true }).click()
  await openPanel(page); await expect(panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox')).toHaveValue(''); await expect(panel(page).getByRole('group', { name: 'Amount', exact: true }).getByLabel(en.filterFrom, { exact: true })).toHaveValue('')
  await panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox').fill('Worker 04'); await panel(page).getByRole('group', { name: 'Amount', exact: true }).getByLabel(en.filterFrom, { exact: true }).fill('430'); await panel(page).getByRole('button', { name: en.applyFilter, exact: true }).click()
  await rows(page, { name: 'Worker 04', amountMin: 430 }); await counts(page, { name: 'Worker 04', amountMin: 430 }); expect(requests).toHaveLength(before + 1)
  await openPanel(page); await expect(panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox')).toHaveValue('Worker 04')
  // Closing through the shared toolbar discards this mounted draft too.
  await panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox').fill('discard-me'); await page.getByRole('button', { name: en.sortAndFilter, exact: true }).click()
  await openPanel(page); await expect(panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox')).toHaveValue('Worker 04')
})

test('URL: reload restores committed settings and current page', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' })
  await footer(page).getByRole('button', { name: '2', exact: true }).click(); await rows(page, { view: 'inactive' }, 10)
  await reloadSDK(page); await settled(page); await rows(page, { view: 'inactive' }, 10)
})

test('URL: copied URL restores the current page as well as settings', async ({ page, context }) => {
  await gotoSDK(page, route); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' })
  await footer(page).getByRole('button', { name: '2', exact: true }).click(); await rows(page, { view: 'inactive' }, 10)
  const other = await context.newPage()
  try { await gotoSDK(other, page.url()); await settled(other); await rows(other, { view: 'inactive' }, 10) } finally { await other.close() }
})

test('URL: back and forward restore settings and history paging', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' })
  await footer(page).getByRole('button', { name: '2', exact: true }).click(); await rows(page, { view: 'inactive' }, 10)
  await tab(page, 'active'); await rows(page, { view: 'active' }); await page.goBack(); await rows(page, { view: 'inactive' }, 10)
  await page.goForward(); await rows(page, { view: 'active' })
})

test('URL: invalid and forbidden parameters and relation IDs are sanitized', async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-staff-session' })
  const filters = JSON.stringify([{ field: 'user', predicate: { eq: 'admin' } }, { field: 'team_id', predicate: { in: ['north'] } }])
  await gotoSDK(page, `${route}?view=invited&rowAccess=invited&sort=forbidden&page=-7&pageSize=13&filters=${encodeURIComponent(filters)}`)
  await settled(page); await rows(page, { actor: 'staff' }); await counts(page, { actor: 'staff' })
  await expect.poll(() => page.url()).not.toMatch(/north|invited|forbidden|pageSize=13/)
  await expect(page.getByText('North team', { exact: true })).toHaveCount(0)
})

test('personal views: save, apply, rename, delete and reload; settings only', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' }); await save(page, 'My inactive')
  await reloadSDK(page); await settled(page); await savedTrigger(page).click()
  await expect(savedMenu(page).getByRole('button', { name: 'My inactive', exact: true })).toBeVisible()
  await expect(savedMenu(page).locator('button[aria-current="true"]')).toHaveCount(0)
  await expect(savedMenu(page).getByRole('button', { name: en.savedViewsRenameThis, exact: true })).toHaveCount(0)
  await expect(savedMenu(page).getByRole('button', { name: en.savedViewsDeleteThis, exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await tab(page, 'active'); await rows(page, { view: 'active' }); await savedTrigger(page).click()
  await savedMenu(page).getByRole('button', { name: 'My inactive', exact: true }).click(); await rows(page, { view: 'active' })
  await savedMenu(page).getByRole('button', { name: en.savedViewsApplyView, exact: true }).click(); await rows(page, { view: 'inactive' })
  await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsRenameThis, exact: true }).click()
  await page.getByRole('textbox', { name: en.savedViewsName, exact: true }).fill('Renamed inactive'); await page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: en.savedViewsName, exact: true }) }).getByRole('button', { name: en.savedViewsConfirm, exact: true }).click()
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('workbase:saved-views:')).map(key => JSON.parse(localStorage.getItem(key)!)))
  record('observations', 'personal-views-storage', stored)
  expect(stored).toHaveLength(1)
  for (const entry of stored[0].entries) expect(Object.keys(entry.search).sort()).toEqual(['direction', 'sort', 'view'])
  await reloadSDK(page); await settled(page); await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: 'Renamed inactive', exact: true }).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsApplyView, exact: true }).click(); await rows(page, { view: 'inactive' })
  await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsDeleteThis, exact: true }).click(); await page.getByRole('button', { name: en.savedViewsDelete, exact: true }).click()
  await reloadSDK(page); await settled(page); await savedTrigger(page).click(); await expect(savedMenu(page).getByRole('button', { name: 'Renamed inactive', exact: true })).toHaveCount(0)
})

test('personal views: update current view through the naming dialog and reload', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' }); await save(page, 'Update me')
  await tab(page, 'active'); await rows(page, { view: 'active' })
  await page.getByRole('button', { name: en.savedViewsSaveChanges, exact: true }).click()
  const naming = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: en.savedViewsName, exact: true }) })
  await naming.getByRole('button', { name: en.savedViewsConfirm, exact: true }).click({ timeout: 5000 })
  await reloadSDK(page); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' })
  await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: 'Update me', exact: true }).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsApplyView, exact: true }).click(); await rows(page, { view: 'active' })
})

test('personal views: rename then update in the same mounted session', async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' }); await save(page, 'Compound inactive')
  await reloadSDK(page); await settled(page); await tab(page, 'active'); await rows(page, { view: 'active' })
  await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: 'Compound inactive', exact: true }).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsApplyView, exact: true }).click(); await rows(page, { view: 'inactive' })
  await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsRenameThis, exact: true }).click()
  await page.getByRole('textbox', { name: en.savedViewsName, exact: true }).fill('Compound renamed')
  const naming = () => page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: en.savedViewsName, exact: true }) })
  await naming().getByRole('button', { name: en.savedViewsConfirm, exact: true }).click()
  await tab(page, 'active'); await rows(page, { view: 'active' }); await page.getByRole('button', { name: en.savedViewsSaveChanges, exact: true }).click()
  // Preserve the original pointer-interaction oracle; never force past an overlay.
  await naming().getByRole('button', { name: en.savedViewsConfirm, exact: true }).click({ timeout: 5000 })
  await reloadSDK(page); await settled(page); await tab(page, 'inactive'); await rows(page, { view: 'inactive' }); await savedTrigger(page).click(); await savedMenu(page).getByRole('button', { name: 'Compound renamed', exact: true }).click(); await savedMenu(page).getByRole('button', { name: en.savedViewsApplyView, exact: true }).click(); await rows(page, { view: 'active' })
})

test('same mounted tab: admin → staff → admin must replace rows, totals, counts and personal namespace', async ({ page, context }) => {
  test.setTimeout(120_000)
  await gotoSDK(page, route); await settled(page); await rows(page); await save(page, 'Admin private view')
  await footer(page).getByRole('button', { name: '3', exact: true }).click(); await rows(page, {}, 20)
  await openPanel(page); await panel(page).getByRole('group', { name: 'Name', exact: true }).getByRole('textbox').fill('admin-only-draft')
  // Real session replacement; observe the shipped authority poll in the same mounted document.
  for (const actor of ['staff', 'admin'] as const) {
    await test.step(`session becomes ${actor}`, async () => {
      await context.setExtraHTTPHeaders({ Authorization: `Bearer list-v2-${actor}-session` })
      await expect.configure({ soft: true }).poll(() => ids(page), { timeout: 38_000, message: `real session transition to ${actor}: seeded first page` }).toEqual(expectedRows({ actor }).slice(0, 10).map(row => row.id))
      const expected = expectedRows({ actor }); const actualIds = await ids(page)
      observations.push({ kind: 'actor', actor, expectedIds: expected.slice(0, 10).map(row => row.id), observedIds: actualIds, expectedTotal: expected.length, observedRange: await footer(page).locator('[data-list-range]').textContent(), expectedCounts: expectedCounts({ actor }), observedTabs: await page.getByRole('group', { name: en.listViews }).textContent() })
      await expect.soft(footer(page).locator('[data-list-range]')).toHaveText(en.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', String(expected.length)))
      for (const [view, count] of Object.entries(expectedCounts({ actor }))) await expect.soft(page.getByRole('group', { name: en.listViews }).getByRole('button', { name: new RegExp(`^${labels[view]}`) })).toHaveText(`${labels[view]}${count}`)
      await expect.soft(panel(page)).toHaveCount(0)
      if (actor === 'staff') { await expect.soft(page.getByRole('button', { name: /^Pending invitations/ })).toHaveCount(0); await expect.soft(page.getByRole('button', { name: new RegExp(en.rowAccessActions) })).toHaveCount(0) }
      await savedTrigger(page).click()
      await expect.soft(savedMenu(page).getByRole('button', { name: 'Admin private view', exact: true })).toHaveCount(actor === 'admin' ? 1 : 0)
      await page.keyboard.press('Escape')
    })
  }
})

test('access: allowed admin actions; denied staff controls and real API authorization', async ({ page, context, request }) => {
  await gotoSDK(page, route); await settled(page)
  for (const [id, state] of [['w001', 'no_account'], ['w002', 'invited'], ['w003', 'signed_in'], ['w005', 'expired']] as const) {
    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: workers.find(worker => worker.id === id)!.name, exact: true }) })
    const trigger = row.getByRole('button', { name: new RegExp(en.rowAccessActions) })
    await expect(trigger).toHaveAccessibleName(new RegExp(en[`rowAccess_${state}`])); await trigger.click(); await expect(page.getByRole('menu')).toContainText(en[`rowAccess_${state}`]); await page.keyboard.press('Escape')
  }
  const allowed = await request.get('/orgs/org-a/row-access/worker/w001', { headers: { 'X-Organization-Id': 'org-a' } }); expect(allowed.status()).toBe(200)
  const noAccessRow = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Worker 001', exact: true }) }); await noAccessRow.getByRole('button', { name: new RegExp(en.rowAccessActions) }).click(); await page.getByRole('menuitem', { name: en.rowFindMember, exact: true }).click(); await expect(page.getByRole('dialog')).toBeVisible(); await page.getByRole('dialog').getByRole('button', { name: en.cancel, exact: true }).click()
  const headers = { Authorization: 'Bearer list-v2-staff-session', 'X-Organization-Id': 'org-a' }
  const denied = await request.get('/orgs/org-a/row-access/worker/w004', { headers }); expect(denied.status()).toBe(403)
  const mutation = await request.post('/orgs/org-a/invitations', { headers, data: { email: 'denied@example.test', target: { entity: 'worker', row: 'w004' } } }); expect(mutation.status()).toBe(403)
  await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-staff-session' }); await gotoSDK(page, route); await settled(page); await rows(page, { actor: 'staff' })
  await expect(page.getByRole('columnheader', { name: en.rowAccess, exact: true })).toHaveCount(0); await expect(page.getByRole('button', { name: new RegExp(en.rowAccessActions) })).toHaveCount(0)
})

for (const width of [360, 390]) for (const language of ['en', 'cs'] as const) test(`paging: 200% text middle page ${width} ${language}`, async ({ page, context }) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 1000 })
  await context.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, `${route}?page=3`)
  await expect(list(page).locator('[data-list-range]')).toBeVisible()
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '32px'
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
  })
  const paging = list(page).locator('[data-list-paging]')
  const previous = paging.getByRole('button', { name: copy.previousPage, exact: true })
  const current = paging.getByRole('button', { name: '3', exact: true })
  const next = paging.getByRole('button', { name: copy.nextPage, exact: true })
  await expect(current).toHaveAttribute('aria-current', 'page')
  await expect(previous).toBeEnabled()
  await expect(next).toBeEnabled()
  await paging.scrollIntoViewIfNeeded()
  // Based on the review's paging-focus/probe geometry: DOM visibility alone
  // misses controls clipped by the paging group's own horizontal viewport.
  const checkPaging = async (phase: string) => {
    const viewport = await paging.evaluate(element => {
      const box = element.getBoundingClientRect()
      return { left: box.left + element.clientLeft, right: box.left + element.clientLeft + element.clientWidth, top: box.top, bottom: box.bottom, scrollLeft: element.scrollLeft, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }
    })
    for (const control of [previous, current, next]) {
      await expect(control).toBeVisible()
      const box = (await control.boundingBox())!
      observations.push({ kind: 'paging-clip', phase, viewport, name: await control.getAttribute('aria-label') ?? await control.textContent(), box })
      expect.soft(box.x).toBeGreaterThanOrEqual(viewport.left)
      expect.soft(box.x + box.width).toBeLessThanOrEqual(viewport.right)
      expect.soft(box.y).toBeGreaterThanOrEqual(viewport.top)
      expect.soft(box.y + box.height).toBeLessThanOrEqual(viewport.bottom)
    }
    expect.soft(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth)
    expect.soft(viewport.scrollLeft).toBe(0)
  }
  await checkPaging('before focus')
  await next.focus()
  await expect(next).toBeFocused()
  await checkPaging('after focusing Next')
  await page.screenshot({ path: `${process.env.LIST_V2_OUTPUT}/paging-200-${width}-${language}.png` })
  // Collapsed page numbers must also leave the keyboard order.
  await previous.focus()
  await page.keyboard.press('Tab'); await expect(current).toBeFocused()
  await page.keyboard.press('Tab'); await expect(next).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('4')
})

// The review's app-boundary probe uses synthetic rows/total to exercise the
// supported offset bound without changing the backend pagination fixtures.
for (const width of [1110, 1231, 1233, 1279, 1280]) for (const language of ['en', 'cs'] as const) for (const number of [900, 1000]) test(`paging: 200% text boundary ${width} ${language} page ${number}`, async ({ page, context }, testInfo) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 1000 })
  await context.addInitScript(language => localStorage.setItem('console-language', language), language)
  await page.route('**/query', async intercepted => {
    const query = intercepted.request().postDataJSON()
    if (query.entity !== 'worker' || !query.includeTotal) return intercepted.continue()
    const response = await intercepted.fetch({ maxRetries: 1, postData: JSON.stringify({ ...query, offset: 0 }) })
    await intercepted.fulfill({ response, json: { ...await response.json(), total: 10010 } })
  })
  await gotoSDK(page, `${route}?page=${number}`)
  await expect(list(page).locator('[data-list-range]')).toBeVisible()
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = '32px'
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
  })
  const paging = list(page).locator('[data-list-paging]')
  const previous = paging.getByRole('button', { name: copy.previousPage, exact: true })
  const current = paging.getByRole('button', { name: String(number), exact: true })
  const next = paging.getByRole('button', { name: copy.nextPage, exact: true })
  await expect(current).toHaveAttribute('aria-current', 'page')
  await expect(previous).toBeEnabled()
  await expect(next).toBeEnabled()
  await paging.scrollIntoViewIfNeeded()
  // Check every clipping ancestor as well as the paging viewport; visible DOM
  // alone missed the section's overflow:hidden in the review reproduction.
  const checkPaging = async (phase: string, controls = [previous, current, next], focusRing = false) => {
    // Observe the completed native focus-ring transition before measuring.
    if (focusRing) await layoutDiagnostics(controls[0], true)
    for (const control of controls) {
      const geometry = await control.evaluate((element, focusRing) => {
        const box = element.getBoundingClientRect()
        const clips = [{ left: 0, right: innerWidth }]
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowX)) {
            const rect = parent.getBoundingClientRect()
            const style = getComputedStyle(parent)
            clips.push({ left: rect.left + parseFloat(style.borderLeftWidth), right: rect.right - parseFloat(style.borderRightWidth) })
          }
        }
        const style = getComputedStyle(element)
        const outlineWidth = style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth)
        const outlineOffset = parseFloat(style.outlineOffset)
        // The shipped Button uses a box-shadow ring; include it as well as any
        // CSS outline so this oracle measures the visible focus indicator.
        const ringWidth = Math.max(0, ...style.boxShadow.split(/,(?![^()]*\))/).filter(shadow => !shadow.includes('inset')).map(shadow => {
          const lengths = Array.from(shadow.matchAll(/(-?[\d.]+)px/g), match => Number(match[1]))
          return lengths.length >= 4 ? lengths[3] : 0
        }))
        const focusExtent = focusRing ? Math.max(0, outlineWidth + outlineOffset, ringWidth) : 0
        return { left: box.left, right: box.right, focusLeft: box.left - focusExtent, focusRight: box.right + focusExtent, outlineWidth, outlineOffset, ringWidth, focusExtent, focused: element === document.activeElement, focusVisible: element.matches(':focus-visible'), clipLeft: Math.max(...clips.map(clip => clip.left)), clipRight: Math.min(...clips.map(clip => clip.right)) }
      }, focusRing)
      observations.push({ kind: 'paging-boundary', phase, number, width, language, geometry })
      if (width === 1110 && number === 1000) {
        const diagnostic = await layoutDiagnostics(control)
        await attachLayoutDiagnostics(page, testInfo, `case-A-${language}-${phase}-${diagnostic.controls[0].name}`, { scenarioWidth: width, phase, number, language, geometry, ...diagnostic })
      }
      await expect(control).toBeVisible()
      expect.soft(geometry.left).toBeGreaterThanOrEqual(geometry.clipLeft)
      expect.soft(geometry.right).toBeLessThanOrEqual(geometry.clipRight)
      if (focusRing) {
        expect(geometry.focused).toBe(true)
        expect(geometry.focusVisible).toBe(true)
        expect(geometry.focusExtent).toBeGreaterThan(0)
        expect.soft(geometry.focusLeft).toBeGreaterThanOrEqual(geometry.clipLeft)
        expect.soft(geometry.focusRight).toBeLessThanOrEqual(geometry.clipRight)
      }
    }
  }
  await checkPaging('before focus')
  if (width === 1110 && number === 1000) await captureSDK(page, 'pagination-before-focus', language, testInfo)
  await next.focus()
  await expect(next).toBeFocused()
  await checkPaging('after focusing Next')
  if (width === 1110 && number === 1000) {
    await captureSDK(page, 'pagination-focused-Next', language, testInfo)
    await previous.focus()
    await checkPaging('after focusing Previous')
    await captureSDK(page, 'pagination-focused-Previous', language, testInfo)
  }
  if (width === 1110 && number === 1000) {
    // Below the supported layout widths, retain native focus/scroll recovery
    // even when Previous/current/Next themselves cannot fit on one line.
    await page.setViewportSize({ width: 320, height: 1000 })
    await paging.scrollIntoViewIfNeeded()
    await previous.focus()
    await checkPaging('overflow fallback after focusing Previous', [previous], true)
    await captureSDK(page, 'pagination-focused-Previous', language, testInfo)
    const overflow = await paging.evaluate(element => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }))
    expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth)
    await page.keyboard.press('Tab')
    await expect(current).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(next).toBeFocused()
    expect.soft(await paging.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
    await checkPaging('overflow fallback after focusing Next', [next], true)
    await captureSDK(page, 'pagination-focused-Next', language, testInfo)
    await page.setViewportSize({ width, height: 1000 })
    // The shell and responsive paging change together after the 320px probe.
    // Observe their settled layout before starting a fresh keyboard traversal.
    await layoutDiagnostics(paging, true)
  }
  // Exercise the visible buttons in DOM order, excluding collapsed numbers.
  const visible = paging.getByRole('button')
  // Parity A/D contract: the list footer is a `@min-[30rem]` container query
  // (ui/src/data-table/list-page.tsx:75). Measured at 200% text (32px root,
  // Chromium, en/cs x pages 900/1000): last collapsed viewport 1279, first full
  // viewport 1280, where the list-footer content box goes 959 -> 960px (30rem)
  // = 280px shell + 2 x 20px footer padding + 960px. Below 1280: 3 controls;
  // from 1280: the full composition (9 for page 900, 7 for page 1000).
  await expect(visible).toHaveCount(width < 1280 ? 3 : number === 900 ? 9 : 7)
  await previous.focus()
  await expect(previous).toBeFocused()
  for (let index = 1; index < await visible.count(); index++) {
    await page.keyboard.press('Tab')
    await expect(visible.nth(index)).toBeFocused()
  }
  await expect(next).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe(String(number + 1))
  await page.unrouteAll({ behavior: 'wait' })
})

for (const density of ['comfortable', 'compact'] as const) test(`#291: applied table typography in ${density} density`, async ({ page }) => {
  await gotoSDK(page, route); await settled(page); await rows(page)
  const table = list(page).locator('[data-slot="data-table"]')
  const accessButtons = table.getByRole('button', { name: new RegExp(en.rowAccessActions) })
  await expect(accessButtons).toHaveCount(10)
  if (density === 'compact') {
    await page.getByRole('button', { name: en.listView, exact: true }).click()
    await page.getByRole('dialog', { name: en.listView }).getByRole('checkbox', { name: en.listDisplayCompact }).click()
    await page.keyboard.press('Escape')
  }
  await expect(table).toHaveAttribute('data-list-density', density)
  // A3a bfef820 (#344): the richer fixture moves Access and adds sortable headers.
  const accessCells = table.getByRole('cell').filter({ has: page.getByRole('button', { name: new RegExp(en.rowAccessActions) }) })
  const ordinaryCells = table.getByRole('cell').filter({ hasNot: page.getByRole('checkbox') }).filter({ hasNot: page.getByRole('button', { name: new RegExp(en.rowAccessActions) }) }).filter({ hasNot: page.getByRole('button', { name: /^Actions for / }) })
  const groups = [
    { name: 'ordinary cells', locator: ordinaryCells },
    { name: 'application access content', locator: accessCells },
    { name: 'application access buttons', locator: accessButtons },
    { name: 'sortable header buttons', locator: table.getByRole('columnheader').getByRole('button') },
    // Status is an enum without a sort hint (its accessible name is the long caption, not 'Status'), so it has no sort button: plain headers are the headers without a button (Application access, Actions, Status).
    { name: 'plain headers', locator: table.getByRole('columnheader').filter({ hasNot: page.getByRole('button') }).filter({ hasNot: page.getByRole('checkbox') }) },
  ]
  // Exact inventory derived from the fixture (8 data columns + Access + Actions;
  // 10 fixture rows; Status plain) and the actor's capabilities, not a run.
  const headerCount = await table.getByRole('columnheader').count()
  expect(headerCount).toBe(11)
  const expectedCounts: Record<string, number> = {
    'ordinary cells': (headerCount - 3) * 10,
    'application access content': 10,
    'application access buttons': 10,
    'sortable header buttons': headerCount - 4,
    'plain headers': 3,
  }
  await expect(accessCells).toHaveCount(10)
  await expect(ordinaryCells).toHaveCount((await table.getByRole('columnheader').count() - 3) * 10)
  // Measure both the cell/control and the actual text parents: nested spans or
  // links can override inheritance even when the shared token selector matches.
  for (const group of groups) {
    expect(await group.locator.count(), `${density}: ${group.name}`).toBe(expectedCounts[group.name])
    const measurements = await group.locator.evaluateAll(elements => elements.map(element => {
      const measure = (node: Element) => {
        const style = getComputedStyle(node)
        return { tag: node.tagName, text: node.textContent?.trim(), badge: !!node.closest('[data-list-badge]'), fontSize: style.fontSize, lineHeight: style.lineHeight }
      }
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const text = []
      let node
      while ((node = walker.nextNode())) {
        const parent = node.parentElement!
        if (node.textContent?.trim() && !parent.closest('svg, .sr-only, [aria-hidden="true"]')) text.push(measure(parent))
      }
      return { root: measure(element), text }
    }))
    observations.push({ kind: 'applied-table-typography', density, group: group.name, measurements })
    for (const [index, measurement] of measurements.entries()) {
      const label = `${density}: ${group.name} ${index}: ${measurement.root.text}`
      // Icon-only access controls still need the same applied button metrics.
      if (group.name !== 'application access buttons') expect(measurement.text.length, label).toBeGreaterThan(0)
      for (const node of [measurement.root, ...measurement.text]) {
        // A1 7bd77c2 (#331): both densities use 12px / 17.76px, including nested text.
        // #443: status badge text is 10px and keeps the row's line height.
        expect.soft({ fontSize: node.fontSize, lineHeight: node.lineHeight }, `${label} (${node.tag})`).toEqual({ fontSize: node.badge ? '10px' : '12px', lineHeight: '17.76px' })
      }
    }
  }
})

for (const width of [1440, 390, 360]) for (const actor of ['admin', 'staff'] as const) for (const language of ['en', 'cs'] as const) test(`G4–G6 polish ${width} ${actor} ${language}`, async ({ page, context }, testInfo) => {
  // Keep every polish assertion failure-producing without masking later checks.
  // Actions and their state assertions still run; expect.poll keeps its existing timing.
  const check = expect.configure({ soft: true })
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 1000 })
  await context.setExtraHTTPHeaders({ Authorization: `Bearer list-v2-${actor}-session` })
  await context.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route)
  await check(list(page).locator('[data-list-range]')).toBeVisible()
  const table = list(page).locator('[data-slot="data-table"]')
  const row = table.locator('tbody [data-row-id]').first()
  await check(table).toHaveAttribute('data-list-density', 'comfortable')
  // A1 7bd77c2 (#331): typography, comfortable66/compact54 rows and desktop title32.
  check(await row.locator('td').first().evaluate(element => [getComputedStyle(element).fontSize, getComputedStyle(element).lineHeight])).toEqual(['12px', '17.76px'])
  check(Math.round((await row.boundingBox())!.height)).toBe(66)
  if (width === 1440) {
    check(await page.locator('h1').evaluate(element => [getComputedStyle(element).fontSize, getComputedStyle(element).fontWeight])).toEqual(['32px', '400'])
    // A2 481625f (#342): shared preview sidebar is 224px.
    await check.poll(async () => Math.round((await page.locator('[data-slot="sidebar-gap"]').boundingBox())!.width)).toBe(224)
  }
  await page.getByRole('button', { name: copy.listView, exact: true }).click()
  const display = page.getByRole('dialog', { name: copy.listView })
  await display.getByRole('checkbox', { name: copy.listDisplayCompact }).click()
  await check(table).toHaveAttribute('data-list-density', 'compact')
  check(Math.round((await row.boundingBox())!.height)).toBe(54)
  check(new URL(page.url()).searchParams.has('compact')).toBe(false)
  await page.keyboard.press('Escape')
  const scroller = list(page).getByRole('region', { name: copy.listScrollRegion })
  await check(scroller).toHaveAttribute('tabindex', '0')
  const cue = list(page).locator('[data-list-overflow]')
  if (width < 500) {
    await check(cue).toHaveAttribute('data-list-overflow', 'end')
    await scroller.focus(); await page.keyboard.press('End')
    await check(cue).toHaveAttribute('data-list-overflow', 'start')
    await page.keyboard.press('Home')
    await check(cue).toHaveAttribute('data-list-overflow', 'end')
    await page.getByRole('button', { name: copy.listView, exact: true }).click()
    for (const checkbox of await display.getByRole('checkbox').all()) {
      if (await checkbox.getAttribute('aria-checked') === 'true' && await checkbox.getAttribute('aria-label') !== copy.listDisplayCompact && await checkbox.textContent() !== copy.listDisplayCompact) {
        // Compact is restored separately; configured data columns can all be hidden.
        const label = await checkbox.evaluate(element => element.closest('label')?.textContent)
        if (label !== copy.listDisplayCompact) await checkbox.click()
      }
    }
    await page.keyboard.press('Escape')
    const fit = await scroller.evaluate(node => ({ scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }))
    observations.push({ kind: 'N3-negative-fit', width, actor, language, ...fit, cueCount: await cue.count() })
    check(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth)
    await check(cue).toHaveCount(0)
  } else {
    // SPEC-DRIFT: A3a bfef820 (#344), this spec's real rich fixture contract
    // (ad65b253:1801): cue iff the same scroll region overflows, with its 1px tolerance.
    const before = await scroller.evaluate(node => ({ scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }))
    observations.push({ kind: 'N3-desktop-overflow', phase: 'before-resize', width, actor, language, ...before, cueCount: await cue.count() })
    await check(cue).toHaveCount(Number(before.scrollWidth > before.clientWidth + 1))
    await page.setViewportSize({ width: 360, height: 1000 })
    await check(cue).toHaveAttribute('data-list-overflow', 'end')
    await page.setViewportSize({ width, height: 1000 })
    // Viewport completion can precede the media-query/React desktop shell commit.
    // Measure after it returns, then allow ResizeObserver and its cue render to run.
    await page.locator('[data-slot="sidebar-gap"]').waitFor({ state: 'attached' })
    const after = await scroller.evaluate(async node => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      return { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }
    })
    observations.push({ kind: 'N3-desktop-overflow', phase: 'after-resize', width, actor, language, ...after, cueCount: await cue.count() })
    await check(cue).toHaveCount(Number(after.scrollWidth > after.clientWidth + 1))
  }
  // Text enlargement may move whole groups, never split Previous/current/Next.
  await page.evaluate(() => { document.documentElement.style.fontSize = '20px' })
  const lookup = page.getByRole('combobox', { name: 'Team', exact: true })
  await insideViewport(lookup, check)
  check((await lookup.boundingBox())!.width).toBeGreaterThanOrEqual(130)
  await check(lookup).toHaveAttribute('placeholder', 'Team')
  const paging = list(page).locator('[data-list-paging]')
  const previous = paging.getByRole('button', { name: copy.previousPage, exact: true })
  const current = paging.locator('[aria-current="page"]')
  const next = paging.getByRole('button', { name: copy.nextPage, exact: true })
  const diagnostic = await layoutDiagnostics(previous.or(current).or(next), true)
  await attachLayoutDiagnostics(page, testInfo, `pagination-atomic-${width}-${actor}-${language}`, { width, actor, language, ...diagnostic })
  const controls = diagnostic.controls
  check(controls).toHaveLength(3)
  // The group may move to another row as a unit. Its three controls must still
  // share a row; no individual-control wrap exception or wider tolerance.
  check(Math.abs(controls[0].box.top - controls[2].box.top)).toBeLessThan(2)
  // The numbered button is shorter than Previous/Next; compare its centerline.
  const centers = controls.map(control => control.box.top + control.box.height / 2)
  check(Math.max(...centers) - Math.min(...centers)).toBeLessThan(2)
  for (const { box, clip, hitAtCenter, disabled } of controls) {
    check(box.left).toBeGreaterThanOrEqual(clip.left)
    check(box.right).toBeLessThanOrEqual(clip.right)
    check(box.top).toBeGreaterThanOrEqual(clip.top)
    check(box.bottom).toBeLessThanOrEqual(clip.bottom)
    if (!disabled) check(hitAtCenter).toBe(true)
  }
  for (let i = 0; i < controls.length; i++) for (let j = i + 1; j < controls.length; j++) {
    const a = controls[i].box; const b = controls[j].box
    check(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).toBe(false)
  }
  const onPage = async (number: number) => {
    await check(current).toHaveText(String(number))
    await check.poll(() => ids(page)).toEqual(expectedRows({ actor }).slice((number - 1) * 10, number * 10).map(row => row.id))
  }
  await next.click(); await onPage(2)
  await previous.click(); await onPage(1)
  const visibleButtons = paging.getByRole('button')
  await current.focus()
  for (let index = 2; index < await visibleButtons.count(); index++) {
    await page.keyboard.press('Tab'); await check(visibleButtons.nth(index)).toBeFocused()
  }
  await check(next).toBeFocused()
  await page.keyboard.press('Enter'); await onPage(2)
  await visibleButtons.nth(1).focus(); await page.keyboard.press('Shift+Tab'); await check(previous).toBeFocused()
  await page.keyboard.press('Space'); await onPage(1)
  await check(list(page).locator('[data-list-page-controls] select')).toBeVisible()
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  // Every actor/locale/viewport exercises a held new key and contextual empty recovery.
  let release: (() => void) | undefined
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route('**/query', async intercepted => {
    const query = intercepted.request().postDataJSON()
    if (query.entity === 'worker' && query.includeTotal) await hold
    await intercepted.continue()
  })
  try {
    await page.getByRole('group', { name: copy.listViews }).getByRole('button', { name: /^Empty workers/ }).click()
    await check(list(page).locator('[data-list-skeleton]')).toHaveCount(5)
    await check(footer(page).getByRole('status')).toHaveText(copy.loading)
    await check(list(page).locator('[data-list-range]')).toHaveCount(0)
    const skeleton = list(page).locator('[data-list-skeleton]').first()
    await check(skeleton.locator('td')).toHaveCount(await table.getByRole('columnheader').count())
    check(Math.round((await skeleton.boundingBox())!.height)).toBe(54)
    release!()
    // D s3 cda97da (#357): configured-view and filtered-empty contracts.
    await check(list(page).getByRole('heading', { name: copy.listS3EmptyViewHeading })).toBeVisible()
    await insideViewport(list(page).getByText(copy.listS3EmptyViewHelp), check)
    await check(list(page).getByRole('button', { name: copy.clearSearchFilters })).toHaveCount(0)
    await page.getByRole('searchbox', { name: copy.search, exact: true }).fill('missing')
    await check(list(page).getByRole('heading', { name: copy.listS3NoMatchesHeading })).toBeVisible()
    await check(list(page).getByText(copy.listEmptyFilteredDescription)).toBeVisible()
    await list(page).getByRole('button', { name: copy.clearSearchFilters }).click()
    await check(list(page).getByText(copy.listS3EmptyViewHelp)).toBeVisible()
    check(new URL(page.url()).searchParams.get('view')).toBe('empty')
    check(new URL(page.url()).searchParams.has('search')).toBe(false)
    await page.getByRole('group', { name: copy.listViews }).getByRole('button', { name: /^All workers/ }).click()
    await check(row).toBeVisible()
    await page.screenshot({ path: `${process.env.LIST_V2_OUTPUT}/polish-${width}-${actor}-${language}.png`, fullPage: true })
  } finally { release?.(); await page.unrouteAll({ behavior: 'wait' }) }
})

test('G6: held initial and new-query skeletons become results; filtered empty clears while preserving the configured view', async ({ page }) => {
  let release: (() => void) | undefined
  let hold = new Promise<void>(resolve => { release = resolve })
  await page.route('**/query', async intercepted => {
    const query = intercepted.request().postDataJSON()
    if (query.entity === 'worker' && query.includeTotal) await hold
    await intercepted.continue()
  })
  try {
    await gotoSDK(page, route)
    await expect(list(page).locator('[data-list-skeleton]')).toHaveCount(5)
    await expect(footer(page).getByRole('status')).toHaveText(en.loading)
    await expect(list(page).locator('[data-list-range]')).toHaveCount(0)
    release!(); await settled(page)
    await tab(page, 'empty'); await rows(page, { view: 'empty' })
    // D s3 cda97da (#357): configured empty view, followed by filtered recovery.
    await expect(list(page).getByRole('heading', { name: en.listS3EmptyViewHeading })).toBeVisible()
    await expect(list(page).getByText(en.listS3EmptyViewHelp)).toBeVisible()
    await expect(list(page).getByRole('button', { name: en.clearSearchFilters })).toHaveCount(0)
    await tab(page, 'active'); await rows(page, { view: 'active' })
    await page.getByRole('searchbox', { name: en.search, exact: true }).fill('no such worker')
    await expect(list(page).getByRole('heading', { name: en.listS3NoMatchesHeading })).toBeVisible()
    await expect(list(page).getByText(en.listEmptyFilteredDescription)).toBeVisible()
    await list(page).getByRole('button', { name: en.clearSearchFilters }).click()
    await rows(page, { view: 'active' })
    expect(new URL(page.url()).searchParams.get('view')).toBe('active')
    const original = await list(page).locator('tbody tr[data-row-id]').first().elementHandle()
    hold = new Promise<void>(resolve => { release = resolve })
    // A real row edit invalidates the list itself without refreshing authority (a new key).
    await list(page).getByRole('row').filter({ has: page.getByRole('link', { name: 'Worker 001', exact: true }) }).getByRole('button', { name: 'Actions for Worker 001', exact: true }).click()
    await page.getByRole('menuitem', { name: en.edit, exact: true }).click()
    const edit = page.getByRole('dialog')
    await edit.getByRole('textbox', { name: 'Name', exact: true }).fill('Worker 001 refreshed')
    await edit.getByRole('button', { name: en.save, exact: true }).click()
    await expect(footer(page).locator('[role="status"]')).toHaveText(en.loading)
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    await expect(list(page).locator('[data-list-skeleton]')).toHaveCount(0)
    release!()
    await expect(edit).toHaveCount(0)
    await expect(footer(page).locator('[data-list-range]')).toHaveAttribute('role', 'status')
    expect(await original!.evaluate(element => element.isConnected)).toBe(true)
    await page.screenshot({ path: `${process.env.LIST_V2_OUTPUT}/polish-empty-recovery.png`, fullPage: true })
  } finally { release?.(); await page.unrouteAll({ behavior: 'wait' }) }
})

for (const width of [1440, 390]) for (const language of ['en', 'cs'] as const) {
  test(`#259 filter control geometry ${width} ${language}`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route)
    await expect(list(page).locator('[data-list-range]')).toBeVisible()
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    const filters = page.getByRole('group', { name: copy.sortAndFilter, exact: true })
    await page.evaluate(async () => { await document.fonts.ready })
    const amount = filters.getByRole('group', { name: 'Amount', exact: true })
    const date = filters.getByRole('group', { name: 'Due date', exact: true })
    const namedControls = [
      { name: `Amount: ${copy.filterOperator}`, band: 'first', locator: amount.getByRole('combobox', { name: copy.filterOperator, exact: true }) },
      { name: `Amount: ${copy.filterFrom}`, band: 'bound', locator: amount.getByRole('spinbutton', { name: copy.filterFrom, exact: true }) },
      { name: `Due date: ${copy.filterOperator}`, band: 'first', locator: date.getByRole('combobox', { name: copy.filterOperator, exact: true }) },
      { name: `Due date: ${copy.filterSingle}`, band: 'bound', locator: date.getByLabel(copy.filterSingle, { exact: true }) },
      { name: `Approved: ${copy.filterValue}`, band: 'toggle', locator: filters.getByRole('group', { name: fieldCaption('approved', language), exact: true }).getByRole('combobox', { name: copy.filterValue, exact: true }) },
      { name: `Name: ${copy.filterContains}`, band: 'first', locator: filters.getByRole('group', { name: 'Name', exact: true }).getByRole('textbox', { name: copy.filterContains, exact: true }) },
      { name: copy.rowAccessFilter, band: 'first', locator: filters.getByRole('combobox', { name: copy.rowAccessFilter, exact: true }) },
    ]
    const geometry = []
    for (const { name, band, locator } of namedControls) {
      await expect(locator).toHaveCount(1)
      await expect(locator).toBeVisible()
      geometry.push({ name, band, ...await locator.evaluate(control => {
        const field = control.closest('form')!.firstElementChild!
        const cell = [...field.children].find(child => child.contains(control))!
        const cellIndex = [...field.children].indexOf(cell)
        const visibleBox = (element: Element) => {
          const rect = element.getBoundingClientRect(), style = getComputedStyle(element)
          return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none' && style.clip === 'auto' && style.clipPath === 'none' ? rect : null
        }
        const rect = control.getBoundingClientRect(), caption = cell.querySelector('legend')
        const captionBox = caption?.getBoundingClientRect()
        // Visible label resolution: aria-labelledby, then control.labels (separate box or wrapping-label text), then the cell legend.
        let label: { source: string; top: number; bottom: number; left: number; rowGap: number | null; halfLeading: number } | null = null
        for (const id of (control.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) {
          const target = document.getElementById(id), box = target && visibleBox(target)
          if (target && box) { label = { source: 'aria-labelledby', top: box.top, bottom: box.bottom, left: box.left, rowGap: parseFloat(getComputedStyle(target.parentElement!).rowGap) || 0, halfLeading: 0 }; break }
        }
        for (const owner of label ? [] : [...((control as HTMLInputElement).labels ?? [])]) {
          if (!owner.contains(control)) {
            const box = visibleBox(owner)
            if (box) { label = { source: 'for', top: box.top, bottom: box.bottom, left: box.left, rowGap: parseFloat(getComputedStyle(owner.parentElement!).rowGap) || 0, halfLeading: 0 }; break }
            continue
          }
          const boxes: DOMRect[] = [], walker = document.createTreeWalker(owner, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.trim() || control.contains(node)) continue
            let element = node.parentElement, visible = true
            for (; element && element !== owner.parentElement; element = element.parentElement) if (!visibleBox(element)) { visible = false; break }
            if (!visible) continue
            const range = document.createRange(); range.selectNodeContents(node)
            const box = range.getBoundingClientRect()
            if (box.width > 1 && box.height > 1) boxes.push(box)
          }
          if (boxes.length) {
            const top = Math.min(...boxes.map(box => box.top)), bottom = Math.max(...boxes.map(box => box.bottom)), style = getComputedStyle(owner)
            label = { source: 'wrapping-text', top, bottom, left: Math.min(...boxes.map(box => box.left)), rowGap: parseFloat(style.rowGap) || 0, halfLeading: ((parseFloat(style.lineHeight) || bottom - top) - (bottom - top)) / 2 }
            break
          }
        }
        const legendBox = caption && visibleBox(caption), legendNext = caption?.nextElementSibling ?? null
        const fieldsetGap = caption && legendNext ? parseFloat(getComputedStyle(caption).marginBlockEnd) + parseFloat(getComputedStyle(legendNext).marginBlockStart) : null
        const legendGap = legendBox && legendNext ? legendNext.getBoundingClientRect().top - legendBox.bottom : null
        if (!label && legendBox) label = { source: 'legend', top: legendBox.top, bottom: legendBox.bottom, left: legendBox.left, rowGap: null, halfLeading: 0 }
        if (!label) throw new Error('no visible label resolves for this control')
        const style = getComputedStyle(control)
        return { tag: control.tagName, top: rect.top, left: rect.left, height: rect.height, width: rect.width, row: cell.getBoundingClientRect().top, cellIndex,
          labelSource: label.source, labelTop: label.top, labelBottom: label.bottom, labelLeft: label.left, rowGap: label.rowGap, halfLeading: label.halfLeading, fieldsetGap, legendGap,
          actualGap: rect.top - label.bottom, bottom: rect.bottom,
          captionTop: captionBox?.top ?? null, captionHeight: captionBox?.height ?? parseFloat(getComputedStyle(cell).lineHeight), captionBottom: captionBox?.bottom ?? cell.getBoundingClientRect().top,
          ariaHidden: control.getAttribute('aria-hidden'), clip: style.clip, clipPath: style.clipPath }
      }) })
    }
    // Keep implementation mirrors in diagnostics, but never measure them as controls.
    const excludedMirrors = await filters.locator('select').evaluateAll(controls => controls.flatMap(control => {
      const rect = control.getBoundingClientRect(), style = getComputedStyle(control)
      return control.getAttribute('aria-hidden') === 'true' || rect.width <= 1 || rect.height <= 1 || style.clip !== 'auto' || style.clipPath !== 'none'
        ? [{ tag: control.tagName, ariaHidden: control.getAttribute('aria-hidden'), width: rect.width, height: rect.height, clip: style.clip, clipPath: style.clipPath }] : []
    }))
    observations.push({ kind: 'filter-control-geometry', width, language, geometry, excludedMirrors })
    const standardHeight = (await filters.getByRole('group', { name: 'Name', exact: true }).getByRole('textbox', { name: copy.filterContains, exact: true }).boundingBox())!.height
    const expectedLabelSource = new Map([
      [`Amount: ${copy.filterOperator}`, 'legend'], [`Amount: ${copy.filterFrom}`, 'wrapping-text'], [`Due date: ${copy.filterOperator}`, 'legend'], [`Due date: ${copy.filterSingle}`, 'wrapping-text'],
      [`Approved: ${copy.filterValue}`, 'aria-labelledby'], [`Name: ${copy.filterContains}`, 'legend'], [copy.rowAccessFilter, 'wrapping-text'],
    ])
    for (const control of geometry) {
      expect(control.width, control.name).toBeGreaterThan(1)
      expect(control.ariaHidden, control.name).not.toBe('true')
      expect(control.clip, control.name).toBe('auto'); expect(control.clipPath, control.name).toBe('none')
      expect.soft(Math.abs(control.height - standardHeight), JSON.stringify(control)).toBeLessThanOrEqual(1)
      const source = expectedLabelSource.get(control.name)
      expect.soft(control.labelSource, `label source: ${JSON.stringify(control)}`).toBe(source)
      // The gap below the own visible label is the declared layout gap: fieldset space-y for a legend, the label/control grid row gap (plus half-leading of wrapping text) otherwise.
      const declaredGap = control.labelSource === 'legend' ? (control.fieldsetGap ?? NaN) : (control.rowGap ?? NaN) + control.halfLeading
      expect.soft(control.actualGap, `gap under own label equals declared gap ${declaredGap}: ${JSON.stringify(control)}`).toBeGreaterThanOrEqual(declaredGap - 1)
      expect.soft(control.actualGap, `gap under own label equals declared gap ${declaredGap}: ${JSON.stringify(control)}`).toBeLessThanOrEqual(declaredGap + 1)
      expect.soft(Math.abs(control.left - control.labelLeft), `left aligned with own label: ${JSON.stringify(control)}`).toBeLessThanOrEqual(1)
      if (control.legendGap !== null) expect.soft(Math.abs(control.legendGap - control.fieldsetGap!), `legend to first child equals fieldset gap: ${JSON.stringify(control)}`).toBeLessThanOrEqual(1)
      expect.soft(control.top, `below caption: ${JSON.stringify(control)}`).toBeGreaterThanOrEqual(control.captionBottom)
    }
    // No accepted A3c rule (#350 ffe4fbe is the implementation, not a band exemption)
    // exempts controls from cross-control alignment: every pair in the same row aligns.
    // Controls stacked inside one cell (RangeFilter operator + bound) are not a row; compare across different cells in the same visual row and band.
    for (const control of geometry) for (const neighbour of geometry.filter(item => item.cellIndex !== control.cellIndex && item.band === control.band && Math.abs(item.row - control.row) <= 1)) {
      expect.soft(Math.abs(control.top - neighbour.top), `same row: ${JSON.stringify({ control, neighbour })}`).toBeLessThanOrEqual(1)
    }
    // Approved vs Name offset (content: wrapped legend plus the toggle's own Value row) is classified only when it is fully explained by the measured layout.
    const approved = geometry.find(control => control.name === `Approved: ${copy.filterValue}`)!, nameControl = geometry.find(control => control.name === `Name: ${copy.filterContains}`)!
    expect.soft(Math.abs(approved.top - nameControl.top - ((approved.captionHeight - nameControl.captionHeight) + (approved.labelBottom - approved.labelTop) + approved.rowGap!)), `Approved offset vs Name is content: ${JSON.stringify({ approved, nameControl })}`).toBeLessThanOrEqual(1)
    // #477: panel controls are 40px, as in the reference (the A3c measurement was 36px).
    const accessGeometry = geometry.find(control => control.name === copy.rowAccessFilter)!
    expect(accessGeometry.height, 'Access select height').toBe(40)
    // Inventory derived from the DOM: the named controls are every user-visible text/select control in the filter area.
    const visibleControls = await filters.locator('input, select, textarea, [role="combobox"]').evaluateAll(controls => controls.filter(control => {
      const rect = control.getBoundingClientRect(), style = getComputedStyle(control)
      const type = control.getAttribute('type')
      return !(control.getAttribute('aria-hidden') === 'true' || rect.width <= 1 || rect.height <= 1 || style.clip !== 'auto' || style.clipPath !== 'none' || style.visibility === 'hidden' || style.display === 'none' || (control.tagName === 'INPUT' && ['hidden', 'checkbox', 'radio', 'button', 'submit'].includes(type ?? '')))
    }).length)
    expect(visibleControls, 'visible filter controls are all named').toBe(geometry.length)
  })

  test(`#259 trigger and panel labels ${width} ${language}`, async ({ page, context }) => {
    const expected = language === 'cs' ? { view: 'Zobrazení', saved: 'Uložené pohledy', columns: 'Sloupce', filters: 'Filtry' } : { view: 'View', saved: 'Saved views', columns: 'Columns', filters: 'Filters' }
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route)
    await expect(list(page).locator('[data-list-range]')).toBeVisible()
    const copy = language === 'cs' ? cs : en
    for (const [current, label] of [[copy.listView, expected.view], [copy.sortAndFilter, expected.filters]]) {
      const trigger = page.getByRole('button', { name: current, exact: true })
      await expect.soft(trigger).toHaveText(label, { timeout: 500 })
      if (current === copy.listView) await expect(trigger.locator('svg')).toHaveAttribute('aria-hidden', 'true')
      await expect.soft(trigger).toHaveAccessibleName(label, { timeout: 500 })
      await expect(trigger).toHaveAttribute('title', label)
      await expect(trigger).toHaveAccessibleDescription(label)
    }
    const saved = page.getByRole('button', { name: copy.listView, exact: true })
    for (const key of ['Enter', 'Space']) {
      await saved.focus()
      await page.keyboard.press(key)
      const menu = page.getByRole('dialog', { name: copy.listView, exact: true })
      await expect(menu).toBeVisible()
      await expect(menu.getByRole('group', { name: copy.savedViewsHeading, exact: true }).getByRole('button')).toHaveText([copy.savedViewsSaveNew, copy.savedViewsClose, copy.savedViewsApplyView])
      await expect(menu.getByRole('region', { name: copy.listDisplayHeading, exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()
      await expect(saved).toBeFocused()
    }
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    await expect.soft(page.getByRole('group', { name: copy.sortAndFilter, exact: true })).toHaveAccessibleName(expected.filters, { timeout: 500 })
  })
}

for (const width of [1440, 360]) for (const language of ['en', 'cs'] as const) {
  test(`#259 Columns icon ${width} ${language}`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route)
    await settled(page)
    const trigger = page.getByRole('button', { name: copy.listView, exact: true })
    await expect(trigger).toHaveAccessibleName(copy.listView)
    await expect(trigger).toHaveAttribute('title', copy.listView)
    await expect(trigger.locator('svg.lucide-columns-3')).toHaveCount(1)
    await expect(trigger.locator('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(await trigger.evaluate(button => button.firstElementChild?.tagName.toLowerCase())).toBe('svg')
  })
}

for (const width of [1440, 1024, 768, 390, 360]) for (const language of ['en', 'cs'] as const) {
  test(`#259 long Columns containment ${width} ${language}`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(language => localStorage.setItem('console-language', language), language)
    let expectedEntries = 0
    // Reuse review1's real console-model probe: 30 hidden fields; Worker/D1 still supplies all rows.
    await page.route('**/console-model', async intercepted => {
      const response = await intercepted.fetch({ maxRetries: 1 }); const body = await response.json()
      for (let index = 0; index < 30; index++) {
        const field = `probe_${index}`
        body.model.entities.worker.fields[field] = { ...body.model.entities.worker.fields.code }
        body.console.entities.worker.list.filter[field] = false
        body.model.entities.worker.listColumns.push(field)
        body.capabilities.entities.worker.readable.push(field)
        body.console.entities.worker.list.columns.push({ field, defaultVisible: false })
      }
      // A3a bfef820 (#344): all configured/granted non-primary columns, Access and Compact.
      const definition = body.console.entities.worker
      const configured = definition.list.columns.filter((column: { field: string }) => body.capabilities.entities.worker.readable.includes(column.field))
      const access = !!((body.model.entities.worker.accountLink || body.model.entities.worker.rowInvitations) && definition.list.rowAccess.column && body.capabilities.resources['invitations.read'])
      expectedEntries = configured.length - 1 + Number(access) + 1
      await intercepted.fulfill({ response, json: body })
    })
    await page.route('**/query', async intercepted => {
      const strip = (value: any): any => Array.isArray(value) ? value.filter(item => typeof item !== 'string' || !item.startsWith('probe_')).map(strip) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strip(item)])) : value
      const response = await intercepted.fetch({ maxRetries: 1, postData: JSON.stringify(strip(intercepted.request().postDataJSON())) })
      await intercepted.fulfill({ response })
    })
    await gotoSDK(page, route); await settled(page)
    await expect.poll(() => ids(page)).toEqual(expectedRows({}).slice(0, 10).map(row => row.id))
    const trigger = page.getByRole('button', { name: copy.listView, exact: true })
    await trigger.focus(); await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: copy.listView, exact: true })
    // A3a bfef820 (#344): derive the expanded inventory before unchanged containment checks.
    await expect(dialog.getByRole('checkbox')).toHaveCount(expectedEntries)
    await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))) })
    const bounds = await dialog.boundingBox()
    observations.push({ kind: 'long-columns-bounds', width, language, bounds })
    expect(bounds!.height).toBeLessThanOrEqual(675)
    await insideViewport(dialog)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const columnList = dialog.locator('[data-list-display-columns]')
    await expect(columnList).toHaveCount(1)
    // Single scroll body (owner disposition 17.12.): pinned chrome outside, one scroller inside; columns list itself never scrolls.
    const scroller = dialog.locator('[data-list-view-scroll]')
    await expect(scroller).toHaveCount(1)
    const scrolling = await scroller.evaluate(element => ({ client: element.clientHeight, scroll: element.scrollHeight, overflow: getComputedStyle(element).overflowY }))
    expect(scrolling.scroll).toBeGreaterThan(scrolling.client)
    expect(scrolling.overflow).toBe('auto')
    const compact = dialog.getByRole('checkbox', { name: copy.listDisplayCompact, exact: true })
    const reset = dialog.getByRole('button', { name: copy.listDisplayReset, exact: true })
    await insideViewport(compact); await insideViewport(reset)
    await columnList.getByRole('checkbox').last().focus()
    expect(await scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await insideViewport(columnList.getByRole('checkbox').last())
    await insideViewport(compact); await insideViewport(reset)
    await compact.click(); await expect(compact).toBeChecked()
    await reset.click(); await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused()
    await trigger.click(); await expect(compact).not.toBeChecked()
    await page.keyboard.press('Escape'); await expect(trigger).toBeFocused()
  })
}

// Original T163 / SDK preview flow: default 47-row seed, direct Columns-open.
for (const variant of variants) for (const { width, height, language } of [
  { width: 390, height: 844, language: 'en' },
  { width: 390, height: 844, language: 'cs' },
  { width: 360, height: 800, language: 'cs' },
]) {
  test(`UI4 B10 original 47 direct containment ${width}x${height} ${language} ${variant}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    // Original SDK preview: default top-level seed, then direct Columns-open.
    await applyVariant(page, variant); await gotoSDK(page, route); await settled(page)
    await expect(footer(page).locator('[data-list-range]')).toHaveText(copy.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', '47'))
    await page.getByRole('button', { name: copy.listView, exact: true }).click()
    const menu = page.getByRole('dialog', { name: copy.listView })
    await expectIdentity(menu, copy, variant, info)
    await menu.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    const measurement = await menu.evaluate(node => {
      const grid = node.querySelector('[data-list-display-columns]')!, css = getComputedStyle(grid)
      const rect = (element: Element) => element.getBoundingClientRect().toJSON()
      return { viewport: { width: innerWidth, height: innerHeight }, fixtureTotal: 47, columnCount: grid.children.length,
        grid: { rect: rect(grid), gridTemplateRows: css.gridTemplateRows, gridAutoRows: css.gridAutoRows, height: css.height, maxHeight: css.maxHeight, clientHeight: grid.clientHeight, scrollHeight: grid.scrollHeight, overflowY: css.overflowY },
        rows: [...grid.children].map(row => {
          const label = row.querySelector('label > span, :scope > span > span:last-child')! as HTMLElement
          const checkbox = row.querySelector('[role="checkbox"]')
          const style = getComputedStyle(row)
          return { text: label.textContent, row: rect(row), label: rect(label), labelScrollHeight: label.scrollHeight, labelClientHeight: label.clientHeight,
            checkbox: checkbox ? rect(checkbox) : null, arrows: [...row.querySelectorAll('[data-move]')].map(rect),
            style: { height: style.height, minHeight: style.minHeight, maxHeight: style.maxHeight, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom } }
        }) }
    })
    record('b10OriginalMeasurements', `${width}x${height}-${language}-${variant}`, measurement)
    const { readFileSync, writeFileSync } = await import('node:fs')
    const manifest = JSON.parse(readFileSync(`${output}/manifest.json`, 'utf8'))
    writeFileSync(`${output}/measure.json`, JSON.stringify(manifest.b10OriginalMeasurements, null, 2))
    await info.attach('B10-original-measure.json', { body: JSON.stringify(measurement, null, 2), contentType: 'application/json' })
    await page.screenshot({ path: `${output}/b10-original-${width}x${height}-${language}-${variant}.png`, animations: 'disabled' })
    expect(measurement.columnCount).toBe(11)
    expect(measurement.rows.map(row => row.text)).toContain(fieldCaption('status', language))
    const check = expect.configure({ soft: true })
    for (const [index, row] of measurement.rows.entries()) {
      const reason = `${width}x${height} ${language}: ${row.text}`
      check(row.label.top, `${reason}: label top contained`).toBeGreaterThanOrEqual(row.row.top - .5)
      check(row.label.bottom, `${reason}: label bottom contained`).toBeLessThanOrEqual(row.row.bottom + .5)
      check(row.label.left, `${reason}: label left contained`).toBeGreaterThanOrEqual(row.row.left - .5)
      check(row.label.right, `${reason}: label right contained`).toBeLessThanOrEqual(row.row.right + .5)
      if (index) check(measurement.rows[index - 1].row.bottom, `${reason}: adjacent rows`).toBeLessThanOrEqual(row.row.top + .5)
      for (const control of [row.checkbox, ...row.arrows].filter(Boolean)) {
        check(control!.top, `${reason}: control top`).toBeGreaterThanOrEqual(row.row.top - .5)
        check(control!.bottom, `${reason}: control bottom`).toBeLessThanOrEqual(row.row.bottom + .5)
        check((control!.top + control!.bottom) / 2, `${reason}: control center lower`).toBeGreaterThanOrEqual(row.row.top)
        check((control!.top + control!.bottom) / 2, `${reason}: control center upper`).toBeLessThanOrEqual(row.row.bottom)
      }
    }
  })
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 360, height: 800 }]) for (const language of ['en', 'cs'] as const) for (const state of ['populated-list', 'Filters-open', 'Columns-open', 'access-menu-open'] as const) test(`SDK preview: ${viewport.width}x${viewport.height} ${language} ${state}`, async ({ page, context }, testInfo) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize(viewport)
  await context.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route); await settled(page)
  if (state === 'Filters-open') {
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    await expect(page.getByRole('group', { name: copy.sortAndFilter, exact: true })).toBeVisible()
  }
  if (state === 'Columns-open') {
    await page.getByRole('button', { name: copy.listView, exact: true }).click()
    await expect(page.getByRole('dialog', { name: copy.listView })).toBeVisible()
  }
  if (state === 'access-menu-open') {
    const trigger = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Worker 002', exact: true }) }).getByRole('button', { name: new RegExp(copy.rowAccessActions) })
    await trigger.click()
    await expect(page.getByRole('menu')).toBeVisible()
  }
  await captureSDK(page, state, language, testInfo)
})


// #266: adapted from wb261-select/measure.ts. Native Chromium selects expose
// their full selected text through the UA shadow tree. The painted arrow has no
// DOM glyph box: its reserved gutter is checked in full and clicked at center.
async function pageSizeGeometry(select: Locator, cdp: CDPSession) {
  const geometry = await select.evaluate((element: HTMLSelectElement) => {
    const rect = (element: Element) => element.getBoundingClientRect().toJSON()
    const style = getComputedStyle(element)
    const box = rect(element)
    const clips = [{ name: 'viewport', clipsX: true, clipsY: true, box: { left: 0, right: innerWidth, top: 0, bottom: innerHeight } }]
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent), bounds = rect(parent)
      const paint = /paint|strict|content/.test(css.contain)
      const clipsX = /auto|scroll|hidden|clip/.test(css.overflowX) || paint
      const clipsY = /auto|scroll|hidden|clip/.test(css.overflowY) || paint
      if (clipsX || clipsY) clips.push({ name: `${parent.tagName}.${parent.className}`, clipsX, clipsY, box: {
        left: bounds.left + parseFloat(css.borderLeftWidth), right: bounds.right - parseFloat(css.borderRightWidth),
        top: bounds.top + parseFloat(css.borderTopWidth), bottom: bounds.bottom - parseFloat(css.borderBottomWidth),
      } })
    }
    const outline = style.outlineStyle === 'none' ? 0 : Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset))
    const ring = Math.max(0, ...style.boxShadow.split(/,(?![^()]*\))/).filter(shadow => !shadow.includes('inset')).map(shadow => {
      const lengths = Array.from(shadow.matchAll(/(-?[\d.]+)px/g), match => Number(match[1]))
      return lengths.length >= 4 ? lengths[3] : 0
    }))
    const extent = Math.max(outline, ring)
    return { box, clips, focusBox: { left: box.left - extent, right: box.right + extent, top: box.top - extent, bottom: box.bottom + extent },
      extent, focusVisible: element.matches(':focus-visible'), focused: document.activeElement === element,
      value: element.value, text: element.selectedOptions[0].text, borderRight: parseFloat(style.borderRightWidth), rootFont: getComputedStyle(document.documentElement).fontSize, dpr: devicePixelRatio }
  })
  const documentNode = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
  type Node = { nodeName: string; nodeId: number; attributes?: string[]; children?: Node[]; shadowRoots?: Node[] }
  const find = (node: Node, predicate: (node: Node) => boolean): Node | undefined => predicate(node) ? node : [...node.children ?? [], ...node.shadowRoots ?? []].map(child => find(child, predicate)).find(Boolean)
  const native = find(documentNode.root, node => node.nodeName === 'SELECT')!
  const inner = find(native, node => !!node.attributes?.includes('-internal-select-inner-element'))!
  const resolved = await cdp.send('DOM.resolveNode', { nodeId: inner.nodeId })
  const response = await cdp.send('Runtime.callFunctionOn', { objectId: resolved.object.objectId, returnByValue: true, functionDeclaration: `function() {
    const range = document.createRange(); range.selectNodeContents(this);
    return { box: this.getBoundingClientRect().toJSON(), text: range.getBoundingClientRect().toJSON(), content: this.textContent };
  }` })
  const nativeText = response.result.value as { box: { left: number; right: number; top: number; bottom: number }; text: { left: number; right: number; top: number; bottom: number }; content: string }
  return { ...geometry, nativeText, caret: { left: nativeText.box.right, right: geometry.box.right - geometry.borderRight, top: geometry.box.top, bottom: geometry.box.bottom } }
}

for (const language of ['en', 'cs'] as const) for (const width of [320, 360, 390]) for (const font of [16, 32]) for (const offered of ['10', 'widest'] as const) test(`page-size fit: ${language} ${width}px font ${font} value ${offered}`, async ({ page, context, browser }, info) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: width === 320 ? 1000 : 844 })
  await context.addInitScript(language => localStorage.setItem('console-language', language), language)
  // Same high-page fixture as the measurement harness and #264 boundary cases.
  await page.route('**/query', async intercepted => {
    const query = intercepted.request().postDataJSON()
    if (query.entity !== 'worker' || !query.includeTotal) return intercepted.continue()
    const response = await intercepted.fetch({ maxRetries: 1, postData: JSON.stringify({ ...query, offset: 0 }) })
    await intercepted.fulfill({ response, json: { ...await response.json(), total: 10010 } })
  })
  await gotoSDK(page, `${route}?page=1000`); await settled(page)
  await page.evaluate(font => { document.documentElement.style.fontSize = `${font}px` }, font)
  const select = footer(page).getByRole('combobox', { name: copy.rowsPerPage, exact: true })
  await layoutDiagnostics(select, true)
  // Read the real offered strings and measure their rendered text, per locale
  // and font. Do not assume that the largest numeric option is the widest.
  const options = await select.evaluate((element: HTMLSelectElement) => {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:fixed;visibility:hidden;white-space:pre'
    probe.style.font = getComputedStyle(element).font
    document.body.append(probe)
    try { return Array.from(element.options, option => {
      probe.textContent = option.text
      const range = document.createRange(); range.selectNodeContents(probe)
      return { value: option.value, text: option.text, width: range.getBoundingClientRect().width }
    }) } finally { probe.remove() }
  })
  const value = offered === '10' ? '10' : options.reduce((a, b) => a.width >= b.width ? a : b).value
  if (offered === 'widest') {
    await select.selectOption(value)
    await expect(select).toHaveValue(value)
    // Page-size changes reset the page. Return to the supported offset bound
    // so Previous and Next are both focusable for the widest selected option.
    await gotoSDK(page, `${route}?page=${Math.floor(9990 / Number(value)) + 1}&pageSize=${value}`); await settled(page)
    await page.evaluate(font => { document.documentElement.style.fontSize = `${font}px` }, font)
  }
  await expect(select).toHaveValue(value)
  const cdp = await context.newCDPSession(page)
  const paging = footer(page).locator('[data-list-paging]')
  for (const state of ['default', 'Previous', 'Next', 'selectFocused'] as const) {
    await paging.scrollIntoViewIfNeeded()
    if (state === 'default') await select.evaluate(element => (element as HTMLElement).blur())
    else if (state === 'selectFocused') {
      // Real Tab from the preceding focusable DOM control, as in measure.ts.
      await select.evaluate(element => {
        const controls = Array.from(document.querySelectorAll<HTMLElement>('button,a[href],input,select,textarea,[tabindex]')).filter(control => control.tabIndex >= 0 && !control.hasAttribute('disabled') && control.getBoundingClientRect().width > 0)
        controls[controls.indexOf(element as HTMLElement) - 1].focus()
      })
      await page.keyboard.press('Tab'); await expect(select).toBeFocused()
    } else {
      const button = paging.getByRole('button', { name: state === 'Previous' ? copy.previousPage : copy.nextPage, exact: true })
      await expect(button).toBeEnabled(); await button.focus(); await expect(button).toBeFocused()
    }
    await layoutDiagnostics(select, true)
    const geometry = await pageSizeGeometry(select, cdp)
    const key = `${language}-${width}-${font}-${value}-${state}`
    const png = `${process.env.LIST_V2_OUTPUT}/page-size-${key}.png`
    await page.screenshot({ path: png, animations: 'disabled' })
    const sample = { sha: provenanceSHA(), locale: language, viewport: page.viewportSize(), font, offered, value, options, state, browser: browser.version(), geometry, png }
    record('pageSize', key, sample)
    observations.push({ kind: 'page-size', ...sample })
    expect(geometry.nativeText.content).toBe(geometry.text)
    expect(geometry.caret.right - geometry.caret.left).toBeGreaterThan(0)
    if (state === 'selectFocused') { expect(geometry.focused).toBe(true); expect(geometry.focusVisible).toBe(true); expect(geometry.extent).toBeGreaterThan(0) }
    const boxes = { trigger: geometry.box, focus: geometry.focusBox, text: geometry.nativeText.text, caret: geometry.caret }
    for (const [name, box] of Object.entries(boxes)) for (const clip of geometry.clips) {
      if (clip.clipsX) { expect.soft(box.left, `${key} ${name} left vs ${clip.name}`).toBeGreaterThanOrEqual(clip.box.left); expect.soft(box.right, `${key} ${name} right vs ${clip.name}`).toBeLessThanOrEqual(clip.box.right) }
      if (clip.clipsY) { expect.soft(box.top, `${key} ${name} top vs ${clip.name}`).toBeGreaterThanOrEqual(clip.box.top); expect.soft(box.bottom, `${key} ${name} bottom vs ${clip.name}`).toBeLessThanOrEqual(clip.box.bottom) }
    }
    // Text must also fit the native select's own inner overflow clip.
    for (const edge of ['left', 'top'] as const) expect.soft(geometry.nativeText.text[edge], `${key} native text ${edge}`).toBeGreaterThanOrEqual(geometry.nativeText.box[edge])
    for (const edge of ['right', 'bottom'] as const) expect.soft(geometry.nativeText.text[edge], `${key} native text ${edge}`).toBeLessThanOrEqual(geometry.nativeText.box[edge])
    for (const [name, box] of Object.entries({ trigger: geometry.box, caret: geometry.caret })) {
      await page.mouse.click((box.left + box.right) / 2, (box.top + box.bottom) / 2)
      expect.soft(await select.evaluate(element => element.matches(':open')), `${key} ${name} click opens`).toBe(true)
      // macOS native menus ignore synthetic Escape; Tab reliably dismisses.
      await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab')
    }
    if (state === 'selectFocused') {
      await select.focus(); await page.keyboard.press('Space')
      expect(await select.evaluate(element => element.matches(':open'))).toBe(true)
      await page.keyboard.press('Tab')
    }
  }
  // Explicit programmatic change, not a claim of native menu key selection.
  await select.selectOption('20')
  await expect(select).toHaveValue('20')
  await expect(page.locator('tbody tr')).toHaveCount(20)
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).not.toBe('1000')
  await info.attach('page-size-options.json', { body: JSON.stringify({ language, font, offered, value, options }), contentType: 'application/json' })
  await cdp.detach()
})
// #265: reuse the reachability probe's real Tab path and raw CSS outline /
// shadow envelope. DOM visibility alone misses clipping by the tabs scroller.
async function viewTabGeometry(target: Locator) {
  return target.evaluate(element => {
    const tab = element as HTMLElement
    const group = tab.parentElement!
    const box = tab.getBoundingClientRect()
    const style = getComputedStyle(tab)
    const outline = style.outlineStyle === 'none' ? 0 : Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset))
    const extent = { left: outline, right: outline, top: outline, bottom: outline }
    for (const shadow of style.boxShadow.replace(/(?:rgba?|hsla?|oklab|oklch|color)\([^)]*\)/g, 'COLOR').split(',')) {
      if (shadow.includes('inset') || shadow === 'none') continue
      const [x, y, blur = 0, spread = 0] = [...shadow.matchAll(/(-?[\d.]+)px/g)].map(match => Number(match[1]))
      if (x === undefined || y === undefined) continue
      const radius = spread + 1.5 * blur
      extent.left = Math.max(extent.left, radius - x); extent.right = Math.max(extent.right, radius + x)
      extent.top = Math.max(extent.top, radius - y); extent.bottom = Math.max(extent.bottom, radius + y)
    }
    const ring = { left: box.left - extent.left, right: box.right + extent.right, top: box.top - extent.top, bottom: box.bottom + extent.bottom }
    const clip = { left: 0, right: innerWidth, top: 0, bottom: innerHeight }
    for (let parent = tab.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent), rect = parent.getBoundingClientRect()
      if (/auto|scroll|hidden|clip/.test(css.overflowX)) { clip.left = Math.max(clip.left, rect.left + parseFloat(css.borderLeftWidth)); clip.right = Math.min(clip.right, rect.right - parseFloat(css.borderRightWidth)) }
      if (/auto|scroll|hidden|clip/.test(css.overflowY)) { clip.top = Math.max(clip.top, rect.top + parseFloat(css.borderTopWidth)); clip.bottom = Math.min(clip.bottom, rect.bottom - parseFloat(css.borderBottomWidth)) }
    }
    const labelNode = tab.firstChild!
    const label = document.createRange(); label.selectNodeContents(labelNode)
    const badge = tab.lastElementChild as HTMLElement
    const badgeText = document.createRange(); badgeText.selectNodeContents(badge)
    const labelStyle = getComputedStyle(labelNode instanceof Element ? labelNode : tab)
    const badgeStyle = getComputedStyle(badge)
    const text = { label: label.toString(), badge: badgeText.toString(), labelFont: labelStyle.fontSize, badgeFont: badgeStyle.fontSize,
      labelOverflow: labelStyle.textOverflow, badgeOverflow: badgeStyle.textOverflow,
      labelWidth: labelNode instanceof HTMLElement ? labelNode.clientWidth : null, labelScrollWidth: labelNode instanceof HTMLElement ? labelNode.scrollWidth : null,
      badgeWidth: badge.clientWidth, badgeScrollWidth: badge.scrollWidth }
    const labelLines = [...label.getClientRects()].map(rect => rect.toJSON())
    return { box: box.toJSON(), ring, label: label.getBoundingClientRect().toJSON(), labelLines, badge: badge.getBoundingClientRect().toJSON(), badgeText: badgeText.getBoundingClientRect().toJSON(), text, clip, outline: style.outline, boxShadow: style.boxShadow,
      focused: document.activeElement === tab, focusVisible: tab.matches(':focus-visible'), scrollLeft: group.scrollLeft, clientWidth: group.clientWidth, scrollWidth: group.scrollWidth,
      window: { x: scrollX, y: scrollY }, font: getComputedStyle(document.documentElement).fontSize, dpr: devicePixelRatio }
  })
}

for (const language of ['en', 'cs'] as const) for (const width of [768, 390, 360]) for (const font of [16, 32]) for (const state of ['focus', 'enter', 'reload'] as const) {
  test(`#265 tabs reveal: ${language} ${width}px ${font}px ${state}`, async ({ page, context, browser }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await context.addInitScript(({ language, font }) => {
      localStorage.setItem('console-language', language)
      const apply = () => { if (document.documentElement) document.documentElement.style.fontSize = `${font}px` }
      apply(); new MutationObserver(apply).observe(document, { childList: true })
    }, { language, font })
    const group = list(page).locator('[data-list-slot="tabs"] [role="group"]')
    const tabs = group.getByRole('button'), last = tabs.last()
    const settleTabs = async () => {
      await expect(tabs).toHaveCount(5)
      await expect(list(page).locator('[data-list-range]')).toBeVisible()
      await page.evaluate(async () => {
        await document.fonts.ready
        await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
        await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
      })
    }
    await gotoSDK(page, state === 'reload' ? `${route}?view=invited` : route)
    await settleTabs()
    const initialWindow = { x: 0, y: 0 }
    // Render the original tab markup/classes at intrinsic width, using this
    // browser's font metrics. Exact equality stays portable across Mac/Linux.
    const baseSize = async (target: Locator = last) => target.evaluate(element => {
      const reference = document.createElement('button')
      reference.type = 'button'
      reference.setAttribute('aria-pressed', element.getAttribute('aria-pressed')!)
      reference.className = 'flex min-h-12 shrink-0 items-center gap-2 border-b-2 border-transparent text-[0.6875rem] leading-4 md:text-xs text-muted-foreground aria-pressed:border-primary aria-pressed:font-semibold aria-pressed:text-foreground'
      reference.append(document.createTextNode(element.firstChild!.textContent!))
      const count = element.querySelector('.tabular-nums')
      if (count) {
        const badge = document.createElement('span')
        badge.className = 'rounded-[7px] border border-[#e8eaf4] px-[7px] py-[3px] text-[0.625rem] tabular-nums'
        badge.textContent = count.textContent
        reference.append(badge)
      }
      Object.assign(reference.style, { position: 'fixed', left: '0', top: '0', width: 'max-content', visibility: 'hidden', pointerEvents: 'none' })
      element.parentElement!.append(reference)
      const { width, height } = reference.getBoundingClientRect()
      reference.remove()
      return { width, height }
    })
    if (state === 'focus') {
      const path = `${output}/${language}-${width}-${font}-initial.png`
      await page.screenshot({ path, animations: 'disabled' })
      record('tabsInitial', `${language}-${width}-${font}`, { screenshot: path, locale: language, viewport: page.viewportSize(), rootFont: font, browser: browser.version(), geometry: await viewTabGeometry(last) })
    }
    const check = async (phase: string, focus = false, target: Locator = last, expectedLabel = 'Pending invitations', expectedBadge = '1') => {
      await settleTabs()
      const geometry = await viewTabGeometry(target)
      const key = `${language}-${width}-${font}-${state}-${phase}`
      const path = `${output}/${key}.png`
      await page.screenshot({ path, animations: 'disabled' })
      record('tabsReveal', key, { locale: language, viewport: page.viewportSize(), rootFont: font, state, phase, browser: browser.version(), screenshot: path, ...geometry })
      await info.attach(`${key}.json`, { body: JSON.stringify(geometry), contentType: 'application/json' })
      expect.soft(geometry.font).toBe(`${font}px`)
      expect.soft(geometry.window).toEqual(initialWindow)
      for (const [name, box] of Object.entries({ tab: geometry.box, ring: geometry.ring, label: geometry.label, badge: geometry.badge, badgeText: geometry.badgeText, ...Object.fromEntries(geometry.labelLines.map((line, index) => [`labelLine${index}`, line])) })) {
        expect.soft(box.left, `${phase} ${name} left`).toBeGreaterThanOrEqual(geometry.clip.left)
        expect.soft(box.right, `${phase} ${name} right`).toBeLessThanOrEqual(geometry.clip.right)
        expect.soft(box.top, `${phase} ${name} top`).toBeGreaterThanOrEqual(geometry.clip.top)
        expect.soft(box.bottom, `${phase} ${name} bottom`).toBeLessThanOrEqual(geometry.clip.bottom)
      }
      expect.soft(geometry.text.label).toBe(expectedLabel)
      expect.soft(geometry.text.badge).toBe(expectedBadge)
      expect.soft(geometry.text.labelOverflow).not.toBe('ellipsis')
      expect.soft(geometry.text.badgeOverflow).not.toBe('ellipsis')
      expect.soft(geometry.text.labelFont).toBe(`${font * (width >= 768 ? .75 : .6875)}px`)
      expect.soft(geometry.text.badgeFont).toBe(`${font * .625}px`)
      expect.soft(geometry.text.badgeScrollWidth).toBeLessThanOrEqual(geometry.text.badgeWidth)
      if (geometry.text.labelWidth !== null) expect.soft(geometry.text.labelScrollWidth).toBeLessThanOrEqual(geometry.text.labelWidth)
      // Base probe dimensions: fitting tabs retain their exact box; only an
      // oversized individual tab may become narrower and wrap its label.
      const reference = await baseSize(target)
      const available = await group.evaluate(element => element.clientWidth - parseFloat(getComputedStyle(element).paddingLeft) - parseFloat(getComputedStyle(element).paddingRight))
      if (reference.width <= available) expect.soft({ width: geometry.box.width, height: geometry.box.height }).toEqual(reference)
      // #443: 12px tabs fit one row at 768px with the default root font.
      if (width === 768 && font === 16) expect.soft(geometry.scrollWidth).toBe(geometry.clientWidth)
      else expect.soft(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth)
      expect.soft(await page.locator('html').getAttribute('lang')).toBe(language)
      if (focus) { expect.soft(geometry.focused).toBe(true); expect.soft(geometry.focusVisible).toBe(true) }
    }
    if (state === 'reload') {
      await expect(last).toHaveAttribute('aria-pressed', 'true')
      await check('initial-selected')
      await reloadSDK(page); await expect(last).toHaveAttribute('aria-pressed', 'true')
      await check('reloaded-selected')
    } else {
      // Start at the body and use the browser's actual sequential focus order.
      for (let index = 0; index < 100 && !await last.evaluate(element => element === document.activeElement); index++) await page.keyboard.press('Tab')
      await expect(last).toBeFocused()
      if (state === 'focus') {
        await check('tab', true)
        await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab')
        await expect(last).toBeFocused(); await check('shift-tab', true)
      } else {
        await page.keyboard.press('Enter'); await expect(last).toHaveAttribute('aria-pressed', 'true')
        expect(new URL(page.url()).searchParams.get('view')).toBe('invited')
        await check('activated', true)
        await page.goBack(); await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')
        await check('history-back-selected', false, tabs.first(), 'All workers', '47')
        await page.goForward(); await expect(last).toHaveAttribute('aria-pressed', 'true')
        await check('history-selected')
        await page.goBack(); await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')
        for (let index = 0; index < 100 && !await last.evaluate(element => element === document.activeElement); index++) await page.keyboard.press('Tab')
        await page.keyboard.press('Space'); await expect(last).toHaveAttribute('aria-pressed', 'true')
        await check('space-selected', true)
        await page.goBack(); await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')
        await last.click(); await expect(last).toHaveAttribute('aria-pressed', 'true')
        await check('click-selected')
      }
    }
  })
}

// #265: counts must not displace a tab focused while the real query is pending.
for (const language of ['en', 'cs'] as const) for (const font of [16, 32]) {
  test(`#265 tabs focus-pending: ${language} 360px ${font}px`, async ({ page, context, browser }, info) => {
    await page.setViewportSize({ width: 360, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await context.addInitScript(({ language, font }) => {
      localStorage.setItem('console-language', language)
      const apply = () => { if (document.documentElement) document.documentElement.style.fontSize = `${font}px` }
      apply(); new MutationObserver(apply).observe(document, { childList: true })
    }, { language, font })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route('**/query', async intercepted => {
      const response = await intercepted.fetch({ maxRetries: 1 })
      await held
      await intercepted.fulfill({ response })
    })
    const group = list(page).locator('[data-list-slot="tabs"] [role="group"]')
    const tabs = group.getByRole('button'), last = tabs.last()
    const check = async (phase: string) => {
      const geometry = await viewTabGeometry(last)
      const key = `${language}-360-${font}-focus-pending-${phase}`
      const path = `${output}/${key}.png`
      await page.screenshot({ path, animations: 'disabled' })
      record('tabsFocusPending', key, { locale: language, viewport: page.viewportSize(), rootFont: font, browser: browser.version(), phase, screenshot: path, ...geometry })
      await info.attach(`${key}.json`, { body: JSON.stringify(geometry), contentType: 'application/json' })
      expect.soft(geometry.focused).toBe(true)
      expect.soft(geometry.focusVisible).toBe(true)
      expect.soft(geometry.font).toBe(`${font}px`)
      expect.soft(geometry.window).toEqual({ x: 0, y: 0 })
      for (const [name, box] of Object.entries({ tab: geometry.box, ring: geometry.ring, label: geometry.label, ...(phase === 'after-counts' ? { badge: geometry.badge, badgeText: geometry.badgeText } : {}), ...Object.fromEntries(geometry.labelLines.map((line, index) => [`labelLine${index}`, line])) })) {
        expect.soft(box.left, `${phase} ${name} left`).toBeGreaterThanOrEqual(geometry.clip.left)
        expect.soft(box.right, `${phase} ${name} right`).toBeLessThanOrEqual(geometry.clip.right)
        expect.soft(box.top, `${phase} ${name} top`).toBeGreaterThanOrEqual(geometry.clip.top)
        expect.soft(box.bottom, `${phase} ${name} bottom`).toBeLessThanOrEqual(geometry.clip.bottom)
      }
    }
    try {
      await gotoSDK(page, route)
      await expect(tabs).toHaveCount(5)
      await expect(group.locator('.tabular-nums')).toHaveCount(0)
      await expect(list(page).locator('[aria-busy="true"]')).toBeVisible()
      await page.evaluate(async () => { await document.fonts.ready })
      for (let index = 0; index < 100 && !await last.evaluate(element => element === document.activeElement); index++) await page.keyboard.press('Tab')
      await expect(last).toBeFocused()
      await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')
      await check('before-counts')
      release()
      await expect(last.locator('.tabular-nums')).toHaveText('1')
      await expect(list(page).locator('[data-list-range]')).toBeVisible()
      await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
      await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')
      await expect(last).toHaveAttribute('aria-pressed', 'false')
      await check('after-counts')
      await expect(page.locator('html')).toHaveAttribute('lang', language)
      expect(new URL(page.url()).searchParams.get('view')).toBeNull()
    } finally { release(); await page.unrouteAll({ behavior: 'wait' }) }
  })
}

for (const width of [1440, 900, 390]) for (const language of ['en', 'cs'] as const) test(`#292 column order ${width} ${language}`, async ({ page, context }) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 900 })
  await context.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route); await settled(page)
  const expectedIds = expectedRows({}).slice(0, 10).map(row => row.id)
  await expect.poll(() => ids(page)).toEqual(expectedIds)
  const headers = list(page).getByRole('columnheader')
  const initial = await headers.allTextContents()
  const initialCells = await list(page).locator('tbody tr').first().getByRole('cell').allTextContents()
  const trigger = page.getByRole('button', { name: copy.listView, exact: true })
  await trigger.focus(); await page.keyboard.press('Enter')
  const menu = page.getByRole('dialog', { name: copy.listView, exact: true })
  // Fixed columns stay visible as rows, with no visibility control or keyboard stop.
  const fixed = menu.locator('[data-fixed]')
  await expect(fixed).toHaveCount(2)
  for (const [index, label] of [initial[1], initial.at(-1)!].entries()) {
    await expect(fixed.nth(index)).toContainText(label)
    await expect(fixed.nth(index).getByRole('checkbox')).toHaveCount(0)
    for (const button of await fixed.nth(index).getByRole('button').all()) await expect(button).toBeDisabled()
  }
  const checks = menu.locator('[data-list-display-columns]').getByRole('checkbox')
  const first = checks.first()
  await expect(first).toBeFocused()
  const column = (await first.locator('..').textContent())!.trim()
  const up = menu.getByRole('button', { name: copy.listDisplayMoveUp.replace('{{column}}', column), exact: true })
  const down = menu.getByRole('button', { name: copy.listDisplayMoveDown.replace('{{column}}', column), exact: true })
  await expect(up).toBeDisabled()
  await expect(menu.getByRole('button', { name: copy.listDisplayMoveDown.replace('{{column}}', copy.rowAccess), exact: true })).toBeDisabled()
  // Use the same Tab/Enter/Space path available to users, including a real DOM move.
  await page.keyboard.press('Tab'); await expect(down).toBeFocused()
  await page.keyboard.press('Enter'); await expect(down).toBeFocused()
  const reordered = [...initial]; [reordered[2], reordered[3]] = [reordered[3], reordered[2]]
  await expect(headers).toHaveText(reordered)
  const reorderedCells = [...initialCells]; [reorderedCells[2], reorderedCells[3]] = [reorderedCells[3], reorderedCells[2]]
  await expect(list(page).locator('tbody tr').first().getByRole('cell')).toHaveText(reorderedCells)
  await page.keyboard.press('Shift+Tab'); await expect(up).toBeFocused()
  await page.keyboard.press('Space'); await expect(up).toBeDisabled(); await expect(down).toBeFocused()
  await expect(headers).toHaveText(initial)
  await down.click()
  const hidden = menu.locator('[data-list-display-columns]').getByRole('checkbox', { checked: false })
  await expect(hidden).toHaveCount(1)
  await hidden.click()
  await menu.getByRole('button', { name: copy.listDisplayReset, exact: true }).click()
  await expect(headers).toHaveText(initial)
  await expect(list(page).locator('tbody tr').first().getByRole('cell')).toHaveText(initialCells)
  // Primary record links and the trailing Actions column survive every move and reset.
  await expect.poll(() => ids(page)).toEqual(expectedIds)
  await expect(menu).toBeHidden(); await expect(trigger).toBeFocused()
})

// A1 uses the production asset tree and real neutral Worker; later slices own shell/toolbar parity.
for (const language of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) {
  for (const state of ['default', 'filters', 'columns'] as const) test(`A1: ${language} ${width} ${state} local font and measured base`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en
    const violations: string[] = [], external: string[] = []
    await page.exposeFunction('a1Violation', (directive: string) => violations.push(directive))
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', event => (window as any).a1Violation(event.violatedDirective)))
    page.on('request', request => { if (new URL(request.url()).origin !== new URL(page.url()).origin && !request.isNavigationRequest()) external.push(request.url()) })
    await context.addInitScript(locale => localStorage.setItem('console-language', locale), language)
    await page.setViewportSize({ width, height: 900 })
    const fontResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/assets/Alata-Regular.ttf')
    const response = await gotoSDK(page, route)
    await expect(list(page).locator('tbody tr').first()).toBeVisible()
    await expect(list(page).getByText(copy.loading, { exact: true })).toHaveCount(0)
    const font = await fontResponse
    expect(font.status()).toBe(200)
    expect(font.headers()['content-type']).toMatch(/^(?:font\/ttf|application\/x-font-ttf)/)
    expect(response!.headers()['content-security-policy']).toContain("default-src 'self'")
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))) })
    if (state === 'filters') await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    if (state === 'columns') await page.getByRole('button', { name: copy.listView, exact: true }).click()
    if (state === 'filters') await expect(page.getByRole('group', { name: copy.sortAndFilter, exact: true })).toBeVisible()
    if (state === 'columns') await expect(page.getByRole('dialog', { name: copy.listView, exact: true })).toBeVisible()
    const measure = () => page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
      const table = document.querySelector('[data-list-density]')!, cell = table.querySelector('td')!, header = table.querySelector('thead tr')!, row = table.querySelector('tbody tr')!
      const style = getComputedStyle(cell)
      // Transparent slots inherit the first painted ancestor surface.
      const surface = (selector: string) => {
        for (let node = document.querySelector(selector); node; node = node.parentElement) {
          const color = getComputedStyle(node).backgroundColor
          if (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') return color
        }
        return 'transparent'
      }
      const surfaces = { appHeader: surface('[data-slot="sidebar-inset"] > header'), canvas: surface('[data-slot="sidebar-inset"]'), tabs: surface('[data-list-slot="tabs"]'), toolbar: surface('[data-list-slot="toolbar"]') }
      const sidebar = document.querySelector('[data-slot="sidebar"]')?.getBoundingClientRect()
      return { fontReady: document.fonts.check('12px Alata'), family: style.fontFamily, fontSize: parseFloat(style.fontSize), lineHeight: parseFloat(style.lineHeight), headerHeight: header.getBoundingClientRect().height, rowHeight: row.getBoundingClientRect().height,
        rowBorder: getComputedStyle(row).borderBottomColor, surfaces, surface: getComputedStyle(table.querySelector('table') ?? table).backgroundColor, panelRadius: getComputedStyle(document.querySelector('[data-slot="list-page"]')!).borderRadius,
        padding: Array.from(row.children).map(cell => { const s = getComputedStyle(cell); return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft] }),
        weights: Array.from(document.querySelectorAll('h1,h2,h3,strong,b,[data-slot="card-title"],[data-slot="dialog-title"]')).map(node => getComputedStyle(node).fontWeight),
        sidebar: sidebar ? { x: sidebar.x, width: sidebar.width } : null, pageWidth: document.documentElement.scrollWidth, viewport: innerWidth }
    })
    const metrics = await measure()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    expect(await measure()).toEqual(metrics)
    expect(metrics.fontReady).toBe(true); expect(metrics.family).toMatch(/^Alata/)
    for (const role of ['appHeader', 'tabs', 'toolbar'] as const) expect(['rgb(255, 255, 255)', 'oklch(1 0 0)'], `${role} stays white`).toContain(metrics.surfaces[role])
    expect(metrics.surfaces.canvas).toBe('oklch(0.976984 0.00397074 286.326)')
    expect(['rgb(255, 255, 255)', 'oklch(1 0 0)']).toContain(metrics.surface); expect(metrics.panelRadius).toBe('14px'); expect(metrics.rowBorder).toBe('rgb(238, 241, 247)')
    expect(metrics.fontSize).toBe(12); expect(metrics.lineHeight).toBeCloseTo(17.76, 2)
    expect(metrics.headerHeight).toBe(45); expect(metrics.rowHeight).toBe(66)
    expect(metrics.padding[0]).toEqual(width >= 1024 ? ['12px', '11px', '12px', '9px'] : ['12px', '15px', '12px', '11px'])
    expect(metrics.weights.every(weight => weight === '400')).toBe(true)
    expect(metrics.pageWidth).toBeLessThanOrEqual(width)
    // Shared shell keeps its 224px desktop navigation down to 850px.
    if (width >= 850) expect(metrics.sidebar?.width).toBe(224)
    else expect(metrics.sidebar).toBeNull()
    expect(violations).toEqual([]); expect(external).toEqual([])
    const { readFileSync, statSync, mkdirSync } = await import('node:fs')
    const { createHash } = await import('node:crypto')
    const { join } = await import('node:path')
    const sourceSHA = provenanceSHA(), build = JSON.parse(readFileSync('packages/frontend-console/dist/build-meta.json', 'utf8'))
    const directory = join(output, sourceSHA); mkdirSync(directory, { recursive: true })
    const name = `A1-${language}-${width}-${state}.png`, path = join(directory, name)
    await page.screenshot({ path, fullPage: true, animations: 'disabled' })
    const bytes = readFileSync(path)
    expect(statSync(path).size).toBeGreaterThan(0)
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    const dimensions = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    const { inflateSync } = await import('node:zlib')
    const chunks: Buffer[] = []
    for (let offset = 8; offset < bytes.length;) {
      const size = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8)
      if (type === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + 8 + size))
      offset += size + 12
    }
    expect(bytes[24]).toBe(8); expect([2, 6]).toContain(bytes[25])
    const pixels = inflateSync(Buffer.concat(chunks)), stride = 1 + dimensions.width * (bytes[25] === 6 ? 4 : 3)
    expect(pixels.length).toBe(stride * dimensions.height)
    expect(Array.from({ length: dimensions.height }, (_, row) => pixels[row * stride]).every(filter => filter <= 4)).toBe(true)
    expect(dimensions.width).toBe(width)
    expect(build.sourceCommit).toBe(sourceSHA)
    record('A1', `${language}-${width}-${state}`, { path, relativePath: `${sourceSHA}/${name}`, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, dimensions, locale: language, state, sourceSHA, builtAssetSHA: build.sha, metrics, status: 'captured; independent visual review pending' })
  })
}

test('A1: failed local font keeps Czech fallback readable; title utilities cannot synthesize bold', async ({ page }) => {
  await page.route('**/Alata-Regular.ttf', route => route.abort())
  await gotoSDK(page, route)
  await expect(list(page).locator('tbody tr').first()).toBeVisible()
  const values = await page.evaluate(async () => {
    await document.fonts.ready
    const probe = document.createElement('section')
    probe.innerHTML = '<h1 class="font-bold">Příliš žluťoučký kůň</h1><h2 class="font-semibold">Účet</h2><h3>Řešení</h3><strong>Český</strong><b>Ďábel</b><div data-slot="card-title" class="font-semibold">Title</div><div data-slot="dialog-title" class="font-bold">Dialog</div>'
    document.body.append(probe)
    const result = { loaded: document.fonts.check('12px Alata'), nodes: Array.from(probe.children).map(node => ({ weight: getComputedStyle(node).fontWeight, family: getComputedStyle(node).fontFamily, width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })) }
    probe.remove(); return result
  })
  expect(values.loaded).toBe(false)
  expect(values.nodes.every(node => node.weight === '400' && node.family.includes('Arial') && node.width > 0 && node.height > 0)).toBe(true)
  await expect(list(page).locator('tbody tr').first()).toBeVisible()
})

test('A1: Czech glyph raster and shared title weights remain local when offline', async ({ page, context }) => {
  await gotoSDK(page, route)
  await expect(list(page).locator('tbody tr').first()).toBeVisible()
  await page.evaluate(async () => {
    await document.fonts.ready
    const probe = document.createElement('section'); probe.id = 'a1-glyph-sample'
    probe.innerHTML = '<h1 class="font-bold">Příliš žluťoučký kůň úpěl ďábelské ódy.</h1><h2 class="font-semibold">ÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ áčďéěíňóřšťúůýž</h2><h3>Řešení</h3><strong>Český</strong><b>Ďábel</b><div data-slot="card-title" class="font-semibold">Title</div><div data-slot="dialog-title" class="font-bold">Dialog</div>'
    document.querySelector('main')!.append(probe)
  })
  await context.setOffline(true)
  const metrics = await page.locator('#a1-glyph-sample').evaluate(node => ({ fontReady: document.fonts.check('12px Alata'), elements: Array.from(node.children).map(element => ({ weight: getComputedStyle(element).fontWeight, family: getComputedStyle(element).fontFamily, width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height })) }))
  expect(metrics.fontReady).toBe(true)
  expect(metrics.elements.every(element => element.weight === '400' && element.family.startsWith('Alata') && element.width > 0 && element.height > 0)).toBe(true)
  const { mkdirSync, readFileSync } = await import('node:fs'), { join } = await import('node:path'), { createHash } = await import('node:crypto')
  const sourceSHA = provenanceSHA(), directory = join(output, sourceSHA); mkdirSync(directory, { recursive: true })
  const path = join(directory, 'A1-cs-glyphs-offline.png')
  await page.screenshot({ path, fullPage: true, animations: 'disabled' })
  const bytes = readFileSync(path), build = JSON.parse(readFileSync('packages/frontend-console/dist/build-meta.json', 'utf8'))
  record('A1', 'cs-glyphs-offline', { path, relativePath: `${sourceSHA}/A1-cs-glyphs-offline.png`, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, dimensions: { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }, locale: 'cs', state: 'glyphs-offline', sourceSHA, builtAssetSHA: build.sha, metrics })
  await context.setOffline(false)
})

// Shell regression helpers share the real server-owned rich fixture below.
async function a2Stable(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}
async function a2Geometry(page: Page) {
  return page.evaluate(() => {
    const box = (node: Element) => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
    const main = document.querySelector('main')!, frame = document.querySelector('[data-slot="sidebar-inset"]')!, toolbar = document.querySelector('[data-list-slot="toolbar"]')!
    const sidebar = document.querySelector('[data-slot="sidebar-container"]')
    return { frame: box(frame), main: box(main), header: box(frame.querySelector('header')!), toolbar: box(toolbar), list: box(document.querySelector('[data-slot="list-page"]')!),
      sidebar: sidebar ? { ...box(sidebar), position: getComputedStyle(sidebar).position } : null, scrollY, documentHeight: document.documentElement.scrollHeight,
      fontReady: document.fonts.check('12px Alata'), font: getComputedStyle(toolbar).fontFamily, pageWidth: document.documentElement.scrollWidth, viewport: innerWidth,
      controls: Array.from(toolbar.querySelectorAll('input:not([type="hidden"]),button')).map(node => ({ ...box(node), name: node.getAttribute('aria-label') ?? node.textContent })).filter(item => item.width && item.height) }
  })
}
async function a2Capture(page: Page, language: 'en' | 'cs', state: string, fullPage = false, closeup = false, prefix = 'A2') {
  await a2Stable(page)
  const { readFileSync, statSync, mkdirSync } = await import('node:fs')
  const { createHash } = await import('node:crypto'), { join } = await import('node:path'), { inflateSync } = await import('node:zlib')
  const sourceSHA = provenanceSHA(), width = page.viewportSize()!.width, directory = join(output, sourceSHA)
  mkdirSync(directory, { recursive: true })
  const name = `${prefix}-${language}-${width}-${state}.png`, path = join(directory, name), metrics = await a2Geometry(page)
  if (closeup) await footer(page).screenshot({ path, animations: 'disabled' })
  else await page.screenshot({ path, fullPage, animations: 'disabled' })
  const bytes = readFileSync(path), dimensions = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  expect(statSync(path).size).toBeGreaterThan(0)
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  const chunks: Buffer[] = []
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') chunks.push(bytes.subarray(offset + 8, offset + 8 + size))
    offset += size + 12
  }
  expect(bytes[24]).toBe(8); expect([2, 6]).toContain(bytes[25])
  const pixels = inflateSync(Buffer.concat(chunks)), stride = 1 + dimensions.width * (bytes[25] === 6 ? 4 : 3)
  expect(pixels.length).toBe(stride * dimensions.height)
  expect(Array.from({ length: dimensions.height }, (_, row) => pixels[row * stride]).every(filter => filter <= 4)).toBe(true)
  if (!closeup) expect(dimensions.width).toBe(width)
  const build = JSON.parse(readFileSync('packages/frontend-console/dist/build-meta.json', 'utf8'))
  expect(build.sourceCommit).toBe(sourceSHA)
  record(prefix, name, { path, relativePath: `${sourceSHA}/${name}`, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, dimensions, locale: language, state, fullPage,
    purpose: closeup ? 'footer close-up; not shell/sidebar evidence' : fullPage ? 'content only; not shell/sidebar evidence' : 'viewport shell/sidebar and controls', sourceSHA, builtAssetSHA: build.sha, metrics, status: 'captured; independent visual review pending' })
}
async function a2ControlsFit(page: Page) {
  const geometry = await a2Geometry(page)
  expect(geometry.fontReady).toBe(true); expect(geometry.font).toMatch(/^Alata/)
  expect(geometry.pageWidth).toBeLessThanOrEqual(geometry.viewport)
  for (const [index, control] of geometry.controls.entries()) {
    expect(control.x, control.name ?? '').toBeGreaterThanOrEqual(geometry.toolbar.x)
    expect(control.right, control.name ?? '').toBeLessThanOrEqual(geometry.toolbar.right)
    for (const other of geometry.controls.slice(index + 1)) expect(control.right <= other.x || other.right <= control.x || control.bottom <= other.y || other.bottom <= control.y, `${control.name} / ${other.name}`).toBe(true)
  }
  return geometry
}
for (const language of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) {
  test(`A2: ${language} ${width} shell toolbar enum and content matrix`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en, label = fieldCaption('status', language)
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(locale => localStorage.setItem('console-language', locale), language)
    await gotoSDK(page, route); await settled(page); await a2Stable(page)
    const initial = await a2ControlsFit(page)
    await a2Stable(page); expect(await a2Geometry(page)).toEqual(initial)
    expect(initial.frame.width).toBe(width >= 850 ? width - 224 : width)
    expect(initial.frame.x).toBe(width >= 850 ? 224 : 0)
    expect(initial.header.height).toBe(width >= 850 ? 76 : 61)
    expect(initial.list.x - initial.main.x).toBe(width >= 750 ? 27 : 14)
    if (width >= 850) {
      expect(initial.sidebar).toMatchObject({ x: 0, y: 0, width: 224, height: 900, position: 'fixed' })
    } else { expect(initial.sidebar).toBeNull(); await expect(page.getByRole('dialog')).toHaveCount(0) }
    if (width >= 1280) {
      expect((await page.getByRole('searchbox', { name: copy.search, exact: true }).boundingBox())!.width).toBe(width === 1440 ? 332 : 275)
      expect(new Set(initial.controls.map(control => control.y)).size).toBe(1)
      expect(initial.toolbar.height).toBe(73) // 40px controls + 32px padding + border
    }
    const trigger = page.getByRole('button', { name: label, exact: true })
    await expect(trigger).toBeVisible()
    await expect(list(page).locator('[data-list-slot="toolbar"]').getByRole('checkbox')).toHaveCount(0)
    await a2Capture(page, language, 'closed-top')
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await a2Stable(page)
    const end = await a2Geometry(page)
    if (width >= 850) expect(end.sidebar).toEqual(initial.sidebar)
    expect(end.scrollY).toBeGreaterThan(0)
    await a2Capture(page, language, 'closed-end')
    await page.evaluate(() => window.scrollTo(0, 0)); await a2Capture(page, language, 'default-content', true)
    await trigger.focus(); await page.keyboard.press('Enter')
    const choices = page.getByRole('dialog', { name: label, exact: true })
    const checkbox = choices.getByRole('checkbox').first()
    await expect(choices.getByRole('checkbox')).toHaveCount(4)
    await expect(checkbox).toBeFocused()
    await page.keyboard.press('Space')
    await expect(checkbox).toBeChecked()
    await expect.poll(() => new URL(page.url()).searchParams.get('filters')).toContain('active')
    await expect.poll(() => ids(page)).toEqual(expectedRows({ status: 'active' }).slice(0, 10).map(row => row.id))
    await page.keyboard.press('Escape'); await expect(trigger).toBeFocused()
    await a2ControlsFit(page); await a2Capture(page, language, 'enum-closed-checked')
    await page.keyboard.press('Enter'); await expect(checkbox).toBeChecked()
    await a2Capture(page, language, 'enum-open-checked')
    const popup = (await choices.boundingBox())!
    expect(popup.x).toBeGreaterThanOrEqual(0); expect(popup.x + popup.width).toBeLessThanOrEqual(width)
    await page.keyboard.press('Tab'); await expect(choices.getByRole('checkbox').nth(1)).toBeFocused()
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Space')
    await expect(checkbox).not.toBeChecked()
    await expect.poll(() => new URL(page.url()).searchParams.has('filters')).toBe(false)
    await expect.poll(() => ids(page)).toEqual(expectedRows().slice(0, 10).map(row => row.id))
    await page.keyboard.press('Escape'); await expect(choices).toBeHidden(); await expect(trigger).toBeFocused()
    await page.keyboard.press('Space'); await expect(choices).toBeVisible()
    await page.keyboard.press('Escape'); await expect(trigger).toBeFocused()
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    await expect(page.getByRole('group', { name: copy.sortAndFilter, exact: true })).toBeVisible()
    await a2ControlsFit(page); await a2Capture(page, language, 'filters-content', true)
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    const display = page.getByRole('button', { name: copy.listView, exact: true })
    expect(await display.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    await display.click(); await expect(page.getByRole('dialog', { name: copy.listView, exact: true })).toBeVisible()
    await a2Capture(page, language, 'columns-content', true)
    await page.keyboard.press('Escape'); await expect(display).toBeFocused()
    await expect(page.getByRole('button', { name: copy.listView, exact: true })).toHaveText(copy.listView)
  })
}
for (const language of ['en', 'cs'] as const) for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test(`A2: ${language} mobile navigation ${reducedMotion} and 200 percent rich content`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width: 390, height: 900 }); await page.emulateMedia({ reducedMotion })
    await context.addInitScript(locale => localStorage.setItem('console-language', locale), language)
    await gotoSDK(page, route); await settled(page); await a2Stable(page)
    await expect(page.locator('[data-slot="sidebar"][data-mobile="true"]')).toHaveCount(0)
    const trigger = page.getByRole('button', { name: copy.openNavigation, exact: true })
    await trigger.click(); await a2Stable(page)
    const navigation = page.getByRole('dialog').filter({ has: page.getByRole('navigation') })
    await expect(navigation).toBeVisible(); await a2Capture(page, language, `navigation-${reducedMotion}`)
    await page.keyboard.press('Escape'); await expect(navigation).toBeHidden(); await expect(trigger).toBeFocused()
    await trigger.click(); await navigation.getByRole('link').filter({ hasText: 'Team' }).first().click()
    await expect(navigation).toBeHidden(); await expect(page.locator('main h1')).toBeFocused()
    await gotoSDK(page, route); await settled(page)
    await page.evaluate(() => { document.documentElement.style.fontSize = '32px' })
    await a2Stable(page); await a2ControlsFit(page)
    await a2Capture(page, language, `long-labels-200-${reducedMotion}`)
  })
}

for (const language of ['en', 'cs'] as const) for (const width of [1440, 390]) for (const state of ['permission-reduced', 'loading', 'error', 'empty'] as const) {
  test(`A2: ${language} ${width} ${state} affected controls`, async ({ page, context }) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(locale => localStorage.setItem('console-language', locale), language)
    let release: (() => void) | undefined
    const hold = new Promise<void>(resolve => { release = resolve })
    if (state === 'permission-reduced') await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-staff-session' })
    else if (state === 'loading' || state === 'error') await page.route('**/query', async intercepted => {
      const query = intercepted.request().postDataJSON()
      if (query.entity !== 'worker' || !query.includeTotal) return intercepted.continue()
      if (state === 'loading') await hold
      await intercepted.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"list_v2_injected_failure"}' })
    })
    try {
      await gotoSDK(page, route)
      if (state === 'permission-reduced') {
        await settled(page)
        const allowed = expectedRows({ actor: 'staff' })
        await expect.poll(() => ids(page)).toEqual(allowed.slice(0, 10).map(row => row.id))
        await expect(footer(page).locator('[data-list-range]')).toHaveText(copy.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', String(allowed.length)))
        await expect(page.getByRole('columnheader', { name: copy.rowAccess, exact: true })).toHaveCount(0)
        await expect(page.getByRole('button', { name: new RegExp(copy.rowAccessActions) })).toHaveCount(0)
      } else if (state === 'empty') {
        await settled(page)
        await page.getByRole('group', { name: copy.listViews }).getByRole('button', { name: /^Empty workers/ }).click()
        // D s3 cda97da (#357): configured-view heading and help replace generic noResults.
        await expect(list(page).getByRole('heading', { name: copy.listS3EmptyViewHeading, exact: true })).toBeVisible()
        await expect(list(page).getByText(copy.listS3EmptyViewHelp, { exact: true })).toBeVisible()
      } else if (state === 'loading') await expect(list(page).locator('[aria-busy="true"]')).toBeVisible()
      else await expect(list(page).getByText(copy.requestFailed, { exact: true }).first()).toBeVisible()
      await a2ControlsFit(page); await a2Capture(page, language, state)
    } finally { release?.(); await page.unrouteAll({ behavior: 'wait' }) }
  })
}

async function a3FooterMetrics(page: Page) {
  return footer(page).evaluate(element => {
    const styles = (node: Element) => { const css = getComputedStyle(node); return { fontSize: css.fontSize, lineHeight: css.lineHeight, fontFamily: css.fontFamily, padding: css.padding, flexDirection: css.flexDirection } }
    return { footer: styles(element), container: styles(element.parentElement!), range: styles(element.querySelector('[data-list-range]')!), select: styles(element.querySelector('select')!) }
  })
}
async function a3Capture(page: Page, language: 'en' | 'cs', state: string, fullPage = false, closeup = false) {
  await a2Capture(page, language, state, fullPage, closeup, 'A3a')
}
async function a3TopEnd(page: Page, language: 'en' | 'cs', state: string) {
  await page.evaluate(() => window.scrollTo(0, 0)); await a3Capture(page, language, `${state}-top`)
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await a3Capture(page, language, `${state}-end`)
}
for (const language of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) {
  test(`A3a: ${language} ${width} real rich fixture filters hint and footer`, async ({ page, context }) => {
    test.setTimeout(120_000)
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await context.addInitScript(locale => localStorage.setItem('console-language', locale), language)
    await gotoSDK(page, route); await settled(page); await a2Stable(page)
    await expect.poll(() => ids(page)).toEqual(workers.slice(0, 10).map(row => row.id))
    const geometry = await a2ControlsFit(page)
    expect(geometry.frame.width).toBe(width >= 850 ? width - 224 : width)
    await a2Stable(page); expect(await a2Geometry(page)).toEqual(geometry)
    const modelResponse = await page.request.get('/o/org-a/console-model')
    expect(modelResponse.status()).toBe(200)
    const server = await modelResponse.json()
    expect(server.model.entities.worker.fields.status.values).toEqual(['active', 'inactive', 'archived', 'pending'])
    expect(server.console.entities.worker.list.filter.status.placement).toBe('toolbar')
    for (const field of ['amount', 'due_on', 'approved', 'team_id']) expect(server.console.entities.worker.list.filter[field]).toBeTruthy()
    await expect(page.locator('tbody [data-list-badge]').first()).toHaveAttribute('data-tone', 'positive')
    await expect(page.locator('tbody')).toContainText('Příliš žluťoučký kůň úpěl ďábelské ódy')
    const metrics = await a3FooterMetrics(page)
    record('footerAfter', `${language}-${width}`, metrics)
    for (const part of [metrics.footer, metrics.range, metrics.select]) {
      expect(part.fontSize).toBe('11px'); expect(part.lineHeight).toBe('16.28px'); expect(part.fontFamily).toBe('Alata, Arial, sans-serif')
    }
    expect(metrics.footer.padding).toBe(width >= 1280 ? '15px 20px' : '14px')
    expect(metrics.footer.flexDirection).toBe(width >= 1280 ? 'row' : 'column')
    await expect(footer(page).locator('[data-list-page-counter]')).toHaveText('1 / 5')
    await expect(footer(page).getByRole('button', { name: copy.previousPage, exact: true })).toBeDisabled()
    await expect(footer(page).getByRole('button', { name: '2', exact: true, includeHidden: true })).toHaveCount(1)
    await a3TopEnd(page, language, 'closed')
    await a3Capture(page, language, 'default-content', true)
    await a3Capture(page, language, 'footer-closeup', false, true)
    // Compare the cue's real overflow with DOM order and the accessible region.
    const scroller = list(page).getByRole('region', { name: copy.listScrollRegion })
    const cue = list(page).locator('[data-list-overflow]')
    const overflows = await scroller.evaluate(node => node.scrollWidth > node.clientWidth + 1)
    if (width <= 900) expect(overflows).toBe(true)
    if (overflows) {
      await expect(cue).toHaveCount(1)
      const cueId = await cue.getAttribute('id')
      await expect(scroller).toHaveAttribute('aria-describedby', cueId!)
      expect(await cue.evaluate(node => !!(node.compareDocumentPosition(node.nextElementSibling!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
      expect((await cue.boundingBox())!.y).toBeLessThan((await scroller.boundingBox())!.y)
      await scroller.focus(); await page.keyboard.press('End'); await expect(cue).toHaveAttribute('data-list-overflow', 'start')
      await a3TopEnd(page, language, 'horizontal-end')
      await scroller.focus(); await page.keyboard.press('Home'); await expect(cue).toHaveAttribute('data-list-overflow', 'end')
    } else await expect(cue).toHaveCount(0)
    const verify = async (expected: typeof workers, field: string) => {
      await expect.poll(() => ids(page)).toEqual(expected.slice(0, 10).map(row => row.id))
      const response = [...observations].reverse().find((entry: any) => entry.kind === 'query' && entry.request.entity === 'worker' && entry.request.includeTotal) as any
      expect(response.status).toBe(200); expect(response.response.total).toBe(expected.length)
      expect(response.response.data.map((row: any) => row.id)).toEqual(expected.slice(0, 10).map(row => row.id))
      expect(expected.length).toBeGreaterThan(0); expect(expected.length).toBeLessThan(workers.length)
      record('realFilterProof', `${language}-${width}-${field}`, { request: response.request, response: response.response, expectedIds: expected.map(row => row.id) })
    }
    // Every enum value is configured, seeded and accepted by the actual endpoint.
    for (const value of ['active', 'inactive', 'archived', 'pending']) {
      await page.getByRole('button', { name: fieldCaption('status', language), exact: true }).click()
      const dialog = page.getByRole('dialog', { name: fieldCaption('status', language), exact: true })
      await expect(dialog.getByRole('checkbox')).toHaveCount(4)
      const choice = dialog.getByRole('checkbox', { name: value, exact: true })
      await choice.click(); await expect(choice).toBeChecked()
      await verify(workers.filter(row => row.status === value), `enum-${value}`)
      if (value === 'active') {
        await a3TopEnd(page, language, 'enum-open-checked')
        await page.keyboard.press('Escape'); await a3TopEnd(page, language, 'enum-closed-checked')
        await page.getByRole('button', { name: fieldCaption('status', language), exact: true }).click()
      }
      await choice.click(); await page.keyboard.press('Escape')
      await expect.poll(() => ids(page)).toEqual(workers.slice(0, 10).map(row => row.id))
    }
    if (width === 1440 || width === 390) {
      for (const field of ['amount', 'due_on', 'approved', 'team_id']) {
        let expected: typeof workers
        if (field === 'team_id') {
          await chooseTeam(page, 'North team'); expected = workers.filter(row => row.team_id === 'north')
        } else {
          await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
          const group = page.getByRole('group', { name: copy.sortAndFilter, exact: true })
          if (field === 'amount') { await group.getByRole('group', { name: 'Amount', exact: true }).getByLabel(copy.filterFrom, { exact: true }).fill('200'); expected = workers.filter(row => row.amount >= 200) }
          else if (field === 'due_on') { await group.getByRole('group', { name: 'Due date', exact: true }).getByLabel(copy.filterSingle, { exact: true }).fill('2026-02-10'); expected = workers.filter(row => row.due_on.startsWith('2026-02-10')) }
          else { await group.getByRole('group', { name: fieldCaption('approved', language), exact: true }).getByRole('combobox').click(); await page.getByRole('option', { name: copy.no, exact: true }).click(); expected = workers.filter(row => !row.approved) }
          await group.getByRole('button', { name: copy.applyFilter, exact: true }).click()
        }
        await verify(expected, field)
        await a3TopEnd(page, language, `filter-${field}`)
        await page.getByRole('button', { name: copy.clearAllFilters, exact: true }).click()
        await expect.poll(() => ids(page)).toEqual(workers.slice(0, 10).map(row => row.id))
      }
    }
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    await a3Capture(page, language, 'filters-content', true)
    await page.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
    await page.getByRole('button', { name: copy.listView, exact: true }).click()
    await a3Capture(page, language, 'columns-content', true)
    // Existing controls also prove the cue disappears when the actual table fits.
    const display = page.getByRole('dialog', { name: copy.listView })
    for (const checkbox of await display.getByRole('checkbox').all()) {
      if (await checkbox.getAttribute('aria-checked') === 'true' && (await checkbox.evaluate(node => node.closest('label')?.textContent)) !== copy.listDisplayCompact) await checkbox.click()
    }
    await page.keyboard.press('Escape'); await expect(cue).toHaveCount(0)
    expect(await scroller.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    await a3Capture(page, language, 'no-overflow')
  })
}

// Range text-fragment rects are a text-bound proxy, not glyph-outline ink bounds.
// Check this proxy against actual clipping edges instead of visible-overflow scrollHeight.
async function captionNotClipped(heading: Locator) {
  const geometry = await heading.evaluate(element => {
    const style = getComputedStyle(element)
    const rects: DOMRect[] = []
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(walker.currentNode)
      rects.push(...Array.from(range.getClientRects()))
    }
    const textBounds = { left: Math.min(...rects.map(rect => rect.left)), right: Math.max(...rects.map(rect => rect.right)), top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom)) }
    const clips = [{ name: 'viewport', x: true, y: true, left: 0, right: innerWidth, top: 0, bottom: innerHeight }]
    for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
      const overflow = getComputedStyle(ancestor)
      if (overflow.overflowX === 'visible' && overflow.overflowY === 'visible') continue
      const rect = ancestor.getBoundingClientRect()
      clips.push({ name: `${ancestor.tagName}[data-slot=${ancestor.getAttribute('data-slot')}]`, x: overflow.overflowX !== 'visible', y: overflow.overflowY !== 'visible', left: rect.left + ancestor.clientLeft, right: rect.left + ancestor.clientLeft + ancestor.clientWidth, top: rect.top + ancestor.clientTop, bottom: rect.top + ancestor.clientTop + ancestor.clientHeight })
    }
    return { textBounds, clips, lines: new Set(rects.map(rect => rect.top)).size, width: innerWidth, textOverflow: style.textOverflow, lineClamp: style.webkitLineClamp, overflowX: style.overflowX, overflowY: style.overflowY, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }
  })
  expect(geometry.lines, 'caption has text line bounds').toBeGreaterThan(0)
  for (const clip of geometry.clips) {
    if (clip.x) {
      expect(geometry.textBounds.left, `caption text bounds within ${clip.name} left`).toBeGreaterThanOrEqual(clip.left - 1)
      expect(geometry.textBounds.right, `caption text bounds within ${clip.name} right`).toBeLessThanOrEqual(clip.right + 1)
    }
    if (clip.y) {
      expect(geometry.textBounds.top, `caption text bounds within ${clip.name} top`).toBeGreaterThanOrEqual(clip.top - 1)
      expect(geometry.textBounds.bottom, `caption text bounds within ${clip.name} bottom`).toBeLessThanOrEqual(clip.bottom + 1)
    }
  }
  expect(geometry.textOverflow, 'caption does not use ellipsis').not.toBe('ellipsis')
  expect(geometry.textOverflow === 'clip' && ((geometry.overflowX !== 'visible' && geometry.scrollWidth > geometry.clientWidth + 1) || (geometry.overflowY !== 'visible' && geometry.scrollHeight > geometry.clientHeight + 1)), 'caption does not clip overflowing text').toBe(false)
  expect(geometry.lineClamp, 'caption does not clamp lines').toBe('none')
  if (geometry.overflowY !== 'visible') expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.clientHeight + 1)
  if (geometry.width === 390) expect(geometry.lines, 'long caption wraps at 390px').toBeGreaterThanOrEqual(2)
}

// #401: translated detail-list and relation captions reach the page, and long titles wrap without clipping.
for (const language of ['en', 'cs'] as const) for (const width of [1440, 900, 390]) test(`#401: ${language} long detail card titles wrap without clipping at ${width}px`, async ({ page }) => {
  const model = await (await page.context().request.get('/o/org-a/console-model')).json()
  const dictionary = model.model.enumLabels[language]
  expect(model.model.entities.team.relations.workers.cardinality).toBe('1:n')
  expect(dictionary.c9_roster).toBeTruthy(); expect(dictionary.relation_workers_team).toBeTruthy()
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, '/o/org-a/e/team/south')
  // Settle the detail page first: late relation/roster /query results grow the cards above the captions and shift them.
  const cards = page.locator('.c2-relations')
  await expect(cards.filter({ has: page.getByRole('heading', { level: 2, name: dictionary.c9_roster, exact: true }) })).toHaveCount(1)
  await expect(cards.filter({ has: page.getByRole('heading', { level: 2, name: dictionary.relation_workers_team, exact: true }) })).toHaveCount(1)
  await expect(page.locator('.c2-relations [aria-busy="true"]')).toHaveCount(0)
  const badges = cards.locator('h2 + [data-slot="badge"], h2 ~ [data-slot="badge"]')
  // The Workers relation card always renders a count badge ('…' while pending), so the badge set is never empty.
  await expect(cards.filter({ has: page.getByRole('heading', { level: 2, name: dictionary.relation_workers_team, exact: true }) }).locator('h2 ~ [data-slot="badge"]')).toHaveText(/^\d+\+?$/)
  expect(await badges.count()).toBeGreaterThan(0)
  for (const badge of await badges.all()) await expect(badge).toHaveText(/^\d+\+?$/)
  for (const copy of [en, cs]) await expect(cards.getByText(copy.loading, { exact: true })).toHaveCount(0)
  await page.evaluate(async () => { await document.fonts.ready })
  for (const caption of [dictionary.c9_roster, dictionary.relation_workers_team]) {
    const heading = page.getByRole('heading', { level: 2, name: caption, exact: true })
    await expect(heading).toBeVisible()
    await heading.scrollIntoViewIfNeeded()
    await insideViewport(heading)
    const box = await heading.evaluate(element => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight, lineHeight: parseFloat(getComputedStyle(element).lineHeight) || 0 }))
    observations.push({ kind: 'caption-geometry', language, width, caption, box })
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1)
    await captionNotClipped(heading)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

// A settled selected row must track late layout changes until manually scrolled.
for (const language of ['en', 'cs'] as const) {
  test(`#265 tabs reveal layout changes preserve manual scroll: ${language} 360px`, async ({ page, context }, info) => {
    await page.setViewportSize({ width: 360, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await context.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, `${route}?view=invited`)
    const group = list(page).locator('[data-list-slot="tabs"] [role="group"]')
    const tabs = group.getByRole('button'), selected = tabs.last()
    await expect(tabs).toHaveCount(5)
    await expect(selected).toHaveAttribute('aria-pressed', 'true')
    await settled(page)
    const initialWindow = await page.evaluate(() => ({ x: scrollX, y: scrollY }))
    const before = await viewTabGeometry(selected)
    // Change a preceding label's width without a React render or selection change.
    await tabs.first().evaluate(element => { (element as HTMLElement).style.paddingRight = '240px' })
    await expect.poll(async () => (await viewTabGeometry(selected)).scrollLeft).toBeGreaterThan(before.scrollLeft + 100)
    const revealed = await viewTabGeometry(selected)
    expect(revealed.box.left).toBeGreaterThanOrEqual(revealed.clip.left)
    expect(revealed.ring.right).toBeLessThanOrEqual(revealed.clip.right)
    expect(revealed.window).toEqual(initialWindow)
    expect(revealed.focused).toBe(false)
    // Horizontal user scrolling leaves the selected tab out of view, unfocused.
    await group.hover()
    await page.mouse.wheel(-10000, 0)
    await expect.poll(() => group.evaluate(element => element.scrollLeft)).toBe(0)
    await tabs.first().evaluate(element => { (element as HTMLElement).style.paddingRight = '320px' })
    await page.evaluate(async () => { await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))) })
    const manual = await viewTabGeometry(selected)
    expect(manual.scrollLeft).toBe(0)
    expect(manual.box.right).toBeGreaterThan(manual.clip.right)
    expect(manual.window).toEqual(initialWindow)
    await info.attach('layout-manual-scroll.json', { body: JSON.stringify({ before, revealed, manual }), contentType: 'application/json' })
  })
}

// A real wheel input cancels even before native scrollLeft changes are delivered.
test('#265 tabs reveal explicit wheel cancels anchor before width changes', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await gotoSDK(page, `${route}?view=invited`)
  const group = list(page).locator('[data-list-slot="tabs"] [role="group"]')
  const tabs = group.getByRole('button'), selected = tabs.last()
  await expect(tabs).toHaveCount(5)
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await settled(page)
  const before = await viewTabGeometry(selected)
  expect(before.focused).toBe(false)
  await group.hover()
  await page.mouse.wheel(-10000, 0)
  await expect.poll(() => group.evaluate(element => element.scrollLeft)).toBe(0)
  await tabs.first().evaluate(element => { (element as HTMLElement).style.paddingRight = '400px' })
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  const after = await viewTabGeometry(selected)
  expect(after.scrollWidth).toBeGreaterThan(before.scrollWidth)
  expect(after.scrollLeft).toBe(0)
  expect(after.box.right).toBeGreaterThan(after.clip.right)
  expect(after.window).toEqual(before.window)
  expect(after.window).toEqual({ x: 0, y: 0 })
  await info.attach('explicit-wheel-width-change.json', { body: JSON.stringify({ before, after }), contentType: 'application/json' })
})

// Export acceptance is additive; existing scenarios and visual oracles stay intact.
async function exportDownload(page: Page, format: 'CSV' | 'XLSX', language: 'en' | 'cs' = 'en') {
  await page.getByRole('button', { name: (language === 'cs' ? cs : en).listExport, exact: true }).click()
  const pending = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: format, exact: true }).click()
  const download = await pending
  expect(download.suggestedFilename()).toMatch(new RegExp(`^worker-\\d{4}-\\d{2}-\\d{2}\\.${format.toLowerCase()}$`))
  await download.saveAs(`${output}/${test.info().title.replace(/[^a-z0-9]+/gi, '-')}.${format.toLowerCase()}`)
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}
// Oracle v3: UI captions, independent seed identities and live API values are separate authorities.
const exportFields = ['id', 'name', 'code', 'team_id', 'status', 'amount', 'due_on', 'approved', 'description']
async function liveExportOracle(page: Page, language: 'en' | 'cs' = 'en', fields = exportFields) {
  const copy = language === 'cs' ? cs : en
  const visibleNames = await list(page).locator('tbody a[data-row-name]').allTextContents()
  const visibleIds = await ids(page)
  // Match a successful confirmed list response to the actual rendered page, not an export request.
  const confirmed = () => [...observations].reverse().find((entry: any) => entry.kind === 'query' && entry.status === 200 && entry.request.entity === 'worker' && entry.request.includeTotal && entry.request.limit === 10 && JSON.stringify(entry.response.data.map((row: any) => row.id)) === JSON.stringify(visibleIds)) as any
  await expect.poll(() => !!confirmed()).toBe(true)
  const query = structuredClone(confirmed().request)
  // Reference :933-934: only displayed fields plus grant-authorized full ID.
  const headers: string[] = []
  for (const field of fields) {
    if (field === 'id') { headers.push(copy.field_id); continue }
    const header = list(page).locator(`th[aria-labelledby$="-${field}"]`)
    await expect(header).toHaveCount(1)
    headers.push(await header.evaluate(node => document.getElementById(node.getAttribute('aria-labelledby')!)!.textContent!.trim()))
  }
  await expect(list(page).locator('th[aria-labelledby$="-created_at"]')).toHaveCount(0)
  const apiRows: Record<string, any>[] = [], pages: unknown[] = []
  let total = -1
  do {
    // Keep every confirmed query operand, including projection, labels, sort, view and page size.
    const request = { ...query, offset: apiRows.length }
    const response = await page.context().request.post('/query', { headers: { 'X-Organization-Id': 'org-a' }, data: request })
    expect(response.status()).toBe(200)
    const body = await response.json()
    expect(Number.isSafeInteger(body.total)).toBe(true)
    if (total >= 0) expect(body.total).toBe(total)
    total = body.total
    expect(body.data.length).toBeGreaterThan(0)
    apiRows.push(...body.data); pages.push({ request, response: body })
  } while (apiRows.length < total)
  expect(apiRows).toHaveLength(total)
  expect(pages).toHaveLength(Math.ceil(total / query.limit))
  const dictionary = fieldLabels[language]
  // Deliberately independent of the production export/cell formatter.
  const cell = (row: Record<string, any>, field: string): string => {
    if (row[field] == null) return '—'
    if (field === 'team_id') {
      expect(row.__labels.team_id.status).toBe('ok')
      return row.__labels.team_id.row.name
    }
    if (field === 'status') return dictionary[`value_${row[field]}_worker`] ?? dictionary[`value_${row[field]}`] ?? (copy as Record<string, string>)[`value_${row[field]}`] ?? String(row[field])
    if (field === 'approved') return row[field] ? copy.yes : copy.no
    if (field === 'amount') return new Intl.NumberFormat(language).format(row[field])
    if (field === 'due_on' || field === 'created_at') return new Intl.DateTimeFormat(language === 'cs' ? 'cs-CZ' : language, { dateStyle: 'medium', timeZone: 'UTC', ...(field === 'created_at' ? { timeStyle: 'short' as const } : {}) }).format(new Date(row[field]))
    return String(row[field])
  }
  const data = apiRows.map(row => fields.map(field => cell(row, field)))
  const exportQueries: any[] = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/query' && request.postDataJSON().entity === 'worker' && request.postDataJSON().limit === 100) exportQueries.push(request.postDataJSON()) })
  return { headers, data, visibleNames, query, total, pages, exportQueries }
}
async function assertLiveExport(data: string[][], oracle: Awaited<ReturnType<typeof liveExportOracle>>, selection: Selection, fields = exportFields, format: 'CSV' | 'XLSX' = 'CSV') {
  expect(data[0]).toEqual(oracle.headers)
  expect(data.slice(1).map(row => row[fields.indexOf('id')])).toEqual(expectedRows(selection).map(row => row.id))
  if (fields.includes('code')) expect(data.slice(1).map(row => row[fields.indexOf('code')])).toEqual(expectedRows(selection).map(row => row.code))
  expect(data.slice(1)).toEqual(oracle.data)
  expect(data.slice(1, oracle.visibleNames.length + 1).map(row => row[fields.indexOf('name')])).toEqual(oracle.visibleNames)
  expect(data.length - 1).toBe(expectedRows(selection).length)
  expect(data.length - 1).toBe(oracle.total)
  expect(oracle.total).toBe(expectedRows(selection).length)
  expect(oracle.exportQueries.length).toBeGreaterThan(0)
  for (const query of oracle.exportQueries) expect(query).toEqual({ ...oracle.query, limit: 100, offset: query.offset, includeTotal: true })
  // Written only AFTER every assertion above succeeds: proves total checks were actually reached.
  const receipt = { kind: 'export-oracle-v3-total-reached', test: test.info().title, format, selection, exported: data.length - 1, independentCount: expectedRows(selection).length, apiTotal: oracle.total, columns: fields, headers: oracle.headers, confirmedQuery: oracle.query, pages: oracle.pages, exportQueries: oracle.exportQueries }
  observations.push(receipt)
  await test.info().attach('export-oracle-v3-total-reached.json', { body: JSON.stringify(receipt, null, 2), contentType: 'application/json' })
}
test('Export: real CSV omits hidden columns and includes full authorized ID and exactly the filtered total', async ({ page }) => {
  const { read, utils } = await import('xlsx')
  await gotoSDK(page, route); await settled(page)
  await tab(page, 'active'); await rows(page, { view: 'active' })
  await page.getByRole('button', { name: en.listView, exact: true }).click()
  await page.getByRole('dialog', { name: en.listView, exact: true }).getByRole('checkbox', { name: 'Code', exact: true }).click()
  await page.keyboard.press('Escape')
  const fields = exportFields.filter(field => field !== 'code')
  const oracle = await liveExportOracle(page, 'en', fields)
  const visibleNames = oracle.visibleNames
  const csv = await exportDownload(page, 'CSV')
  expect([...csv.subarray(0, 3)]).toEqual([239, 187, 191])
  const data = utils.sheet_to_json<string[]>(read(csv, { type: 'buffer', raw: true }).Sheets.Sheet1, { header: 1 })
  expect(data[0]).toEqual(oracle.headers)
  expect(data.slice(1).map(row => row[0])).toEqual(expectedRows({ view: 'active' }).map(row => row.id))
  expect(data[0]).not.toContain('Code')
  expect(visibleNames).toHaveLength(10)
  expect(data.slice(1, visibleNames.length + 1).map(row => row[fields.indexOf('name')])).toEqual(visibleNames)
  expect(data).toHaveLength(expectedRows({ view: 'active' }).length + 1)
  expect(data[0]).not.toContain(en.rowAccess)
  await assertLiveExport(data, oracle, { view: 'active' }, fields)
})
test('Export: XLSX parses and equals CSV textual content with real restricted row grants', async ({ page, context }) => {
  const { read, utils } = await import('xlsx')
  await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-staff-session' })
  await gotoSDK(page, route); await settled(page)
  const oracle = await liveExportOracle(page)
  const csv = await exportDownload(page, 'CSV'), xlsx = await exportDownload(page, 'XLSX')
  const book = read(xlsx, { type: 'buffer' })
  expect(book.SheetNames).toEqual(['Data'])
  const actual = utils.sheet_to_json<string[]>(book.Sheets.Data, { header: 1, defval: '' })
  const expected = utils.sheet_to_json<string[]>(read(csv, { type: 'buffer', raw: true }).Sheets.Sheet1, { header: 1, defval: '' })
  expect(actual).toEqual(expected)
  expect(actual.slice(1).map(row => row[exportFields.indexOf('name')])).toEqual(expectedRows({ actor: 'staff' }).map(row => row.name))
  await assertLiveExport(expected, oracle, { actor: 'staff' })
  await assertLiveExport(actual, oracle, { actor: 'staff' }, exportFields, 'XLSX')
})
test('Export: field without a read grant is absent from downloaded CSV and server projection', async ({ page, context }) => {
  const { read, utils } = await import('xlsx')
  await context.setExtraHTTPHeaders({ Authorization: 'Bearer list-v2-export-reader-session' })
  const queries: any[] = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/query') queries.push(request.postDataJSON()) })
  await gotoSDK(page, route); await settled(page)
  const fields = exportFields.filter(field => field !== 'description')
  const oracle = await liveExportOracle(page, 'en', fields)
  const csv = await exportDownload(page, 'CSV')
  const data = utils.sheet_to_json<string[]>(read(csv, { type: 'buffer', raw: true }).Sheets.Sheet1, { header: 1 })
  expect(data[0]).not.toContain('Description')
  expect(data[0]).toHaveLength(8)
  expect(data).toHaveLength(workers.length + 1)
  const exports = queries.filter(query => query.entity === 'worker' && query.limit === 100)
  expect(exports.length).toBeGreaterThan(0)
  for (const query of exports) expect(query.select).not.toContain('description')
  const response = await context.request.post('/query', { headers: { 'X-Organization-Id': 'org-a' }, data: { entity: 'worker', select: ['id', 'description'], limit: 1 } })
  expect(response.status()).toBe(403)
  await assertLiveExport(data, oracle, {}, fields)
})
// Complete locale/format/grant matrix also uses active identity/filter checks. No seed reset.
for (const language of ['en', 'cs'] as const) for (const actor of ['admin', 'staff', 'export-reader'] as const) test(`Export oracle v3: ${language} ${actor} active CSV and XLSX all rows and columns`, async ({ page, context }) => {
  const { read, utils } = await import('xlsx')
  await context.setExtraHTTPHeaders({ Authorization: `Bearer list-v2-${actor}-session` })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, `${route}?view=active`); await settled(page)
  const selection: Selection = { view: 'active', actor: actor === 'staff' ? 'staff' : 'admin' }
  await expect.poll(() => ids(page)).toEqual(expectedRows(selection).slice(0, 10).map(row => row.id))
  const fields = actor === 'export-reader' ? exportFields.filter(field => field !== 'description') : exportFields
  const oracle = await liveExportOracle(page, language, fields)
  expect(oracle.visibleNames).toHaveLength(Math.min(10, expectedRows(selection).length))
  const matrices: string[][][] = []
  for (const format of ['CSV', 'XLSX'] as const) {
    const bytes = await exportDownload(page, format, language)
    const book = read(bytes, { type: 'buffer', ...(format === 'CSV' ? { raw: true } : {}) })
    const data = utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
    await assertLiveExport(data, oracle, selection, fields, format)
    matrices.push(data)
  }
  expect(matrices[1]).toEqual(matrices[0])
})
for (const failure of ['over-limit', 'page-error'] as const) test(`Export: ${failure} shows an error without a download event`, async ({ page }) => {
  await gotoSDK(page, route); await settled(page)
  let downloads = 0
  page.on('download', () => downloads++)
  await page.route('**/query', async route => {
    const query = route.request().postDataJSON()
    if (query.entity !== 'worker' || query.limit !== 100) return route.continue()
    if (failure === 'page-error') return route.fulfill({ status: 422, json: { error: { code: 'query_too_expensive' } } })
    const response = await route.fetch({ maxRetries: 1 })
    const body = await response.json()
    // Explicit failure injection, never a passing data path.
    return route.fulfill({ response, json: { ...body, total: 10_001 } })
  })
  await page.getByRole('button', { name: en.listExport, exact: true }).click()
  await page.getByRole('menuitem', { name: 'CSV', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText(failure === 'over-limit' ? en.listExportLimit : en.listExportFailed)
  await expect(page.getByRole('button', { name: en.listExport, exact: true })).toBeEnabled()
  expect(downloads).toBe(0)
})
for (const width of [390, 900, 1440]) test(`Export: Czech capture with Export visible at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(() => localStorage.setItem('console-language', 'cs'))
  await gotoSDK(page, route); await settled(page)
  const button = page.getByRole('button', { name: cs.listExport, exact: true })
  await insideViewport(button)
  const actionLabels = await list(page).locator('.list-v2-actions button').allTextContents()
  expect(actionLabels.findIndex(label => label.trim() === cs.listView)).toBeGreaterThanOrEqual(0)
  expect(actionLabels.findIndex(label => label.trim() === cs.listExport)).toBeGreaterThan(actionLabels.findIndex(label => label.trim() === cs.listView))
  await page.screenshot({ path: `${output}/export-cs-${width}.png`, fullPage: true })
  await info.attach(`Export Czech ${width}`, { path: `${output}/export-cs-${width}.png`, contentType: 'image/png' })
})

// UI3 multi-page extension; UI4 explicitly updates export and selection-index oracles.
// Only this suite replaces the completed baseline runtime with a fresh seed extension.
test.describe('Export multi-page runtime', () => {
  test.beforeAll(async () => {
    await stop?.()
    stop = undefined
    stop = await setup({ worker: 'list-v2-worker.ts', seed: 'list-v2-export-multi-seed.ts' })
  })
  for (const count of [100, 101, 205]) for (const format of ['CSV', 'XLSX'] as const) test(`EN ${count} rows ${format} reaches API total`, async ({ page }, info) => {
    const { read, utils } = await import('xlsx')
    // Independent identities: no runtime seed import and no production query/formatter.
    const expected = Array.from({ length: count }, (_, index) => {
      const suffix = String(index + 1).padStart(3, '0')
      return { id: `multi-${count}-${suffix}`, code: `P${count}-${suffix}` }
    })
    await gotoSDK(page, `${route}?search=Page${count}`); await settled(page)
    await expect.poll(() => ids(page)).toEqual(expected.slice(0, 10).map(row => row.id))
    await expect(footer(page).locator('[data-list-range]')).toHaveText(en.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', String(count)))
    const oracle = await liveExportOracle(page)
    const bytes = await exportDownload(page, format)
    const book = read(bytes, { type: 'buffer', ...(format === 'CSV' ? { raw: true } : {}) })
    const data = utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
    expect(data[0]).toEqual(oracle.headers)
    expect(data.slice(1).map(row => row[exportFields.indexOf('code')])).toEqual(expected.map(row => row.code))
    expect(data.slice(1)).toEqual(oracle.data)
    expect(data.slice(1, oracle.visibleNames.length + 1).map(row => row[exportFields.indexOf('name')])).toEqual(oracle.visibleNames)
    expect(data.length - 1).toBe(expected.length)
    expect(data.length - 1).toBe(oracle.total)
    expect(oracle.total).toBe(expected.length)
    expect(oracle.exportQueries).toHaveLength(Math.ceil(count / 100))
    expect(oracle.exportQueries.map(query => query.offset)).toEqual(Array.from({ length: Math.ceil(count / 100) }, (_, index) => index * 100))
    for (const [index, query] of oracle.exportQueries.entries()) expect(query).toEqual({ ...oracle.query, limit: 100, offset: index * 100, includeTotal: true })
    const receipt = { kind: 'export-multi-total-reached', test: info.title, language: 'en', format, expectedCount: expected.length, exported: data.length - 1, apiTotal: oracle.total, expectedCodes: expected.map(row => row.code), headers: oracle.headers, columns: exportFields, confirmedQuery: oracle.query, apiPages: oracle.pages, exportQueries: oracle.exportQueries }
    observations.push(receipt)
    await info.attach('export-multi-total-reached.json', { body: JSON.stringify(receipt, null, 2), contentType: 'application/json' })
  })
  for (const language of ['en', 'cs'] as const) for (const count of [100, 101, 205]) test(`UI4 selection ${language} ${count} across pages preview and exports`, async ({ page }, info) => {
    const { read, utils } = await import('xlsx')
    const copy = language === 'cs' ? cs : en
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    const network: { method: string; path: string; body: any }[] = []
    page.on('request', request => { if (new URL(request.url()).origin === new URL(page.url()).origin) network.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.method() === 'POST' ? request.postDataJSON() : undefined }) })
    await gotoSDK(page, `${route}?search=Page${count}`); await settled(page)
    await page.getByRole('button', { name: copy.listExport, exact: true }).click()
    await expect(page.getByRole('menuitem', { name: /only selection|jen výběr/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(page.getByRole('button', { name: copy.listExport, exact: true })).toBeFocused()
    const first = page.getByRole('checkbox', { name: copy.listSelectRow.replace('{{id}}', `multi-${count}-001`), exact: true })
    await first.focus(); await page.keyboard.press('Space'); await expect(first).toBeChecked()
    const pageBox = page.getByRole('checkbox', { name: copy.listSelectPage, exact: true })
    expect(await pageBox.evaluate(node => { const header = node.closest('th')!; return document.getElementById(header.getAttribute('aria-labelledby')!)?.textContent })).toBe(copy.listSelectPage)
    await expect(pageBox).toHaveAttribute('aria-checked', 'mixed')
    // Sparse selection exports exactly one authorized row, in both formats.
    for (const format of ['CSV', 'XLSX'] as const) {
      await page.getByRole('button', { name: copy.listExport, exact: true }).click()
      const download = page.waitForEvent('download')
      await page.getByRole('menuitem', { name: `${copy.listExportSelection.replace('{{count}}', '1')} — ${format === 'CSV' ? copy.listExportCsv : copy.listExportXlsx}`, exact: true }).click()
      const file = await download, stream = await file.createReadStream(), chunks: Buffer[] = []
      for await (const chunk of stream!) chunks.push(Buffer.from(chunk))
      const book = read(Buffer.concat(chunks), { type: 'buffer', raw: true })
      const data = utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
      expect(data).toHaveLength(2); expect(data[1][0]).toBe(`multi-${count}-001`)
    }
    await pageBox.check(); await expect(pageBox).toBeChecked()
    await page.getByRole('button', { name: copy.listSelectAll.replace('{{count}}', String(count)), exact: true }).click()
    await page.getByRole('button', { name: copy.nextPage, exact: true }).click(); await settled(page)
    await expect(page.getByRole('checkbox', { name: copy.listSelectPage, exact: true })).toBeChecked()
    for (const format of ['CSV', 'XLSX'] as const) {
      const before = network.length
      await page.getByRole('button', { name: copy.listExport, exact: true }).click()
      const download = page.waitForEvent('download')
      await page.getByRole('menuitem', { name: `${copy.listExportSelection.replace('{{count}}', String(count))} — ${format === 'CSV' ? copy.listExportCsv : copy.listExportXlsx}`, exact: true }).click()
      const file = await download, stream = await file.createReadStream(), chunks: Buffer[] = []
      for await (const chunk of stream!) chunks.push(Buffer.from(chunk))
      const book = read(Buffer.concat(chunks), { type: 'buffer', raw: true })
      const data = utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
      expect(data.slice(1).map(row => row[0])).toEqual(Array.from({ length: count }, (_, i) => `multi-${count}-${String(i + 1).padStart(3, '0')}`))
      expect(network.slice(before).filter(r => r.path === '/query' && r.body.limit === 100).map(r => r.body.offset)).toEqual(Array.from({ length: Math.ceil(count / 100) }, (_, i) => i * 100))
      expect(data[0]).not.toContain(language === 'cs' ? 'Vytvořeno' : 'Created at')
    }
    await page.getByRole('button', { name: copy.listPrepareMessage, exact: true }).click()
    const preview = page.getByRole('dialog', { name: copy.listPrepareMessage, exact: true })
    await expect(preview.getByRole('listitem')).toHaveCount(count)
    await expect(preview.getByRole('listitem').first()).toHaveText(`multi-${count}-001`)
    await preview.getByRole('textbox', { name: copy.listMessageTitle, exact: true }).fill('Hello')
    await preview.getByRole('textbox', { name: copy.listMessageBody, exact: true }).fill('Local draft')
    await preview.getByRole('button', { name: copy.listReviewMessage, exact: true }).click()
    await expect(preview).toContainText(copy.listMessagePreviewOnly)
    await page.keyboard.press('Escape')
    expect(network.filter(r => !['GET', 'HEAD'].includes(r.method) && !(r.method === 'POST' && r.path === '/query'))).toEqual([])
    await info.attach('ui4-network.json', { body: JSON.stringify(network, null, 2), contentType: 'application/json' })
    await page.getByRole('button', { name: copy.listClearSelection, exact: true }).click()
    await expect(page.getByRole('region', { name: copy.listSelection, exact: true })).toHaveCount(0)
    await page.getByRole('checkbox', { name: copy.listSelectPage, exact: true }).check()
    await page.getByRole('searchbox').fill(count === 101 ? 'Page100' : 'Page101'); await settled(page)
    await expect(page.getByRole('region', { name: copy.listSelection, exact: true })).toHaveCount(0)
  })

  // UI4-A's two archived recipient/network cases now live with their multi-seed runtime.
  for (const language of ['en', 'cs'] as const) test(`UI4 complete recipients and all-origin no-mutation network ${language}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    const network: { method: string; url: string; data: string | null }[] = []
    page.on('request', request => network.push({ method: request.method(), url: request.url(), data: request.postData() }))
    await gotoSDK(page, `${route}?search=Page205`); await settled(page)
    const pageBox = page.getByRole('checkbox', { name: copy.listSelectPage, exact: true })
    await expect(pageBox).toBeEnabled()
    await pageBox.focus(); await page.keyboard.press('Space'); await expect(pageBox).toBeChecked()
    await page.getByRole('button', { name: copy.listSelectAll.replace('{{count}}', '205'), exact: true }).click()
    await page.getByRole('button', { name: copy.listPrepareMessage, exact: true }).click()
    const preview = page.getByRole('dialog', { name: copy.listPrepareMessage, exact: true })
    const expected = Array.from({ length: 205 }, (_, i) => `multi-205-${String(i + 1).padStart(3, '0')}`)
    await expect(preview.getByRole('listitem')).toHaveText(expected)
    await preview.getByRole('textbox', { name: copy.listMessageTitle, exact: true }).fill('Local title')
    await preview.getByRole('textbox', { name: copy.listMessageBody, exact: true }).fill('Local body')
    await preview.getByRole('button', { name: copy.listReviewMessage, exact: true }).click()
    await expect(preview.getByRole('listitem')).toHaveText(expected)
    await expect(preview).toContainText(copy.listMessagePreviewOnly)
    await page.keyboard.press('Escape'); await expect(preview).toHaveCount(0)
    const origin = new URL(page.url()).origin
    const mutations = network.filter(r => !['GET', 'HEAD'].includes(r.method) && !(r.method === 'POST' && new URL(r.url).origin === origin && new URL(r.url).pathname === '/query'))
    expect(mutations).toEqual([])
    expect(network.filter(r => new URL(r.url).origin !== origin)).toEqual([])
    await info.attach('ui4-all-origin-network.json', { body: JSON.stringify({ expectedRecipients: expected, mutations, network }, null, 2), contentType: 'application/json' })
  })

  for (const count of [101, 205]) for (const width of [390, 1440]) for (const language of ['en', 'cs'] as const) test(`UI4-A2 bounded preview ${count} recipients ${width}px ${language}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    const network: { method: string; url: string; data: string | null }[] = []
    page.on('request', request => network.push({ method: request.method(), url: request.url(), data: request.postData() }))
    await page.setViewportSize({ width, height: 500 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    const geometry: unknown[] = []
    try {
      await gotoSDK(page, `${route}?search=Page205`); await settled(page)
      await expect(footer(page).locator('[data-list-range]')).toHaveText(copy.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', '205'))
      if (count === 101) { await page.getByRole('searchbox').fill('Page101'); await settled(page) }
      await expect(footer(page).locator('[data-list-range]')).toHaveText(copy.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', String(count)))
      await page.getByRole('checkbox', { name: copy.listSelectPage, exact: true }).check()
      await page.getByRole('button', { name: copy.listSelectAll.replace('{{count}}', String(count)), exact: true }).click()
      const trigger = page.getByRole('button', { name: copy.listPrepareMessage, exact: true })
      await trigger.click()
      const preview = page.getByRole('dialog', { name: copy.listPrepareMessage, exact: true })
      await expect(preview).toBeVisible()
      await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
      const header = preview.locator('[data-slot="dialog-header"]')
      const actions = preview.locator('[data-slot="mutation-footer"]')
      const close = actions.getByRole('button', { name: copy.close, exact: true })
      const review = actions.getByRole('button', { name: copy.listReviewMessage, exact: true })
      const selectedCount = preview.getByText(copy.listSelectedCount.replace('{{count}}', String(count)), { exact: true })
      const chromeInViewport = async (phase: string) => {
        geometry.push({ phase, metrics: await preview.evaluate(node => ({ scrollY, scrollTop: node.scrollTop, className: node.className, headerHeight: node.style.getPropertyValue('--wb-dialog-header-height'), footerHeight: node.style.getPropertyValue('--wb-dialog-footer-height'), boxes: [...node.querySelectorAll('[data-slot="dialog-header"], [data-slot="mutation-footer"], [data-slot="mutation-footer"] button')].map(n => ({ slot: n.getAttribute('data-slot'), text: n.textContent, position: getComputedStyle(n).position, rect: n.getBoundingClientRect().toJSON() })) })) })
        for (const target of [header, actions, close, review, selectedCount]) await insideViewport(target)
      }
      await chromeInViewport('open')
      await expect(review).toBeDisabled()
      const expected = Array.from({ length: count }, (_, i) => `multi-${count}-${String(i + 1).padStart(3, '0')}`)
      await expect(preview.getByRole('listitem')).toHaveText(expected)
      const recipients = preview.getByRole('list', { name: copy.listRecipients, exact: true })
      const bounds = await recipients.evaluate(node => ({ client: node.clientHeight, scroll: node.scrollHeight, overflow: getComputedStyle(node).overflowY, inBody: !!node.closest('[data-slot="form-dialog-body"]') }))
      expect(bounds.inBody).toBe(true); expect(bounds.overflow).toBe('auto'); expect(bounds.scroll).toBeGreaterThan(bounds.client); expect(bounds.client).toBeLessThanOrEqual(120)
      const title = preview.getByRole('textbox', { name: copy.listMessageTitle, exact: true })
      await expect(title).toHaveAttribute('maxlength', '100')
      await title.fill('x'.repeat(101)); await expect(title).toHaveValue('x'.repeat(100))
      await preview.getByRole('textbox', { name: copy.listMessageBody, exact: true }).fill('Local draft\n' + Array.from({ length: 20 }, (_, i) => `Draft line ${i}`).join('\n'))
      await expect(review).toBeEnabled()
      await title.focus()
      const before = await page.evaluate(() => window.scrollY)
      const tabOrder: string[] = []
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab')
        tabOrder.push(await page.evaluate(() => document.activeElement?.textContent ?? ''))
        if (await close.evaluate(node => node === document.activeElement)) break
      }
      await expect(close).toBeFocused()
      const after = await page.evaluate(() => window.scrollY)
      geometry.push({ phase: 'keyboard', before, after, tabOrder })
      expect(after, 'Tab from first input to Close must not shift window.scrollY').toBe(before)
      // Focus scrolling may move the body; chrome must remain reachable.
      for (const target of [header, actions, close, review]) await insideViewport(target)
      await review.click()
      await expect(preview.getByRole('listitem')).toHaveText(expected)
      await expect(preview).toContainText('x'.repeat(100))
      await expect(preview).toContainText('Local draft')
      await expect(preview).toContainText(copy.listMessagePreviewOnly)
      for (const target of [header, actions, close]) await insideViewport(target)
      await page.keyboard.press('Escape'); await expect(preview).toHaveCount(0)
      await expect(trigger).toBeFocused()
      // Reopening starts a new local draft; footer Close also restores the trigger.
      await trigger.click()
      await expect(preview.getByRole('textbox', { name: copy.listMessageTitle, exact: true })).toHaveValue('')
      await close.click(); await expect(preview).toHaveCount(0); await expect(trigger).toBeFocused()
    } finally {
      const origin = new URL(page.url()).origin
      const mutations = network.filter(r => !['GET', 'HEAD'].includes(r.method) && !(r.method === 'POST' && new URL(r.url).origin === origin && new URL(r.url).pathname === '/query'))
      await info.attach('ui4a2-full-case-network-and-geometry.json', { body: JSON.stringify({ count, width, language, geometry, mutations, network }, null, 2), contentType: 'application/json' })
      expect(mutations, 'full-case network allows only GET/HEAD and existing POST /query').toEqual([])
      expect(network.filter(r => new URL(r.url).origin !== origin)).toEqual([])
    }
  })

})

// Visual oracle: source-derived invariant plus paired crops of the real control.
for (const language of ['en', 'cs'] as const) for (const width of [390, 900, 1440]) test(`UI3 visual export and display ${language} ${width}px`, async ({ page }, info) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route); await settled(page)
  const button = page.getByRole('button', { name: copy.listExport, exact: true })
  await insideViewport(button)
  await page.mouse.move(0, 0)
  const style = await button.evaluate(element => {
    const css = getComputedStyle(element)
    return { borderStyle: css.borderStyle, borderWidth: css.borderWidth, backgroundColor: css.backgroundColor, icons: [...element.querySelectorAll('svg')].map(svg => svg.getAttribute('class')) }
  })
  expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(style.borderWidth).toBe('0px')
  expect(style.icons).toHaveLength(1)
  expect(style.icons[0]).toContain('lucide-download')
  await button.screenshot({ path: `${output}/ui3-export-${language}-${width}-crop.png`, animations: 'disabled' })
  await button.click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'CSV', exact: true })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'XLSX', exact: true })).toBeVisible()
  await page.screenshot({ path: `${output}/ui3-export-${language}-${width}-open.png`, animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: copy.listView, exact: true }).click()
  const display = page.getByRole('dialog', { name: copy.listView, exact: true })
  await insideViewport(display)
  await expect(display.getByRole('checkbox', { name: copy.listDisplayCompact, exact: true })).toBeVisible()
  await expect(display.getByRole('button', { name: copy.listDisplayReset, exact: true })).toBeVisible()
  const displayBox = await display.boundingBox()
  await page.screenshot({ path: `${output}/ui3-display-${language}-${width}-open.png`, animations: 'disabled' })
  await info.attach('ui3-control-style.json', { body: JSON.stringify({ language, width, style, displayBox }), contentType: 'application/json' })
})

test('V2 /me handler delayed past the test body: disposed without cleanup, completes with it', async ({ browser }) => {
  // Each case owns its context, so the control's expected rejection stays inside it.
  async function holdMe() {
    const context = await browser.newContext(), page = await context.newPage()
    let release!: () => void, holding!: () => void
    const released = new Promise<void>(done => { release = done }), started = new Promise<void>(done => { holding = done })
    let routed = 0, held = 0
    const outcomes: unknown[] = []
    await applyVariant(page, 'V2', { routed: () => { routed++ }, held: () => { held++; holding(); return released }, ended: error => { outcomes.push(error) } })
    await page.goto(route); await started
    await expect.poll(() => held, { message: 'every intercepted /me has its response' }).toBe(routed)
    const ended = async () => { await expect.poll(() => outcomes.length).toBe(held); return outcomes }
    return { context, page, release, ended }
  }

  const before = await holdMe()
  await before.context.close(); before.release()
  const errors = await before.ended()
  for (const error of errors) expect(String(error)).toContain('Response has been disposed')
  console.log(`[V2 /me handler] before: ${String(errors[0]).split('\n')[0]}`)

  const after = await holdMe()
  let cleaned = false
  const cleanup = waitForMeHandlers(after.page).then(() => { cleaned = true })
  await after.page.evaluate(() => 0) // A browser round trip: a cleanup that does not wait has finished by now.
  expect(cleaned, 'cleanup waits for the held /me handler').toBe(false)
  after.release(); await cleanup; await after.context.close()
  for (const error of await after.ended()) expect(error).toBeUndefined()
  console.log('[V2 /me handler] after: ok')
})

for (const language of ['en', 'cs'] as const) test(`UI4 visible export order ${language} CSV XLSX`, async ({ page }) => {
  const { read, utils } = await import('xlsx')
  const copy = language === 'cs' ? cs : en
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route); await settled(page)
  await page.getByRole('button', { name: copy.listView, exact: true }).click()
  const display = page.getByRole('dialog', { name: copy.listView, exact: true })
  const code = await list(page).locator('th[aria-labelledby$="-code"]').evaluate(node => document.getElementById(node.getAttribute('aria-labelledby')!)!.textContent!.trim())
  const hiddenCaption = await display.locator('[data-list-display-columns]').getByRole('checkbox', { checked: false }).evaluate(node => node.closest('label')!.textContent!.trim())
  await display.getByRole('button', { name: copy.listDisplayMoveDown.replace('{{column}}', code), exact: true }).click()
  await page.keyboard.press('Escape')
  const fields = [...exportFields]; [fields[2], fields[3]] = [fields[3], fields[2]]
  const oracle = await liveExportOracle(page, language, fields)
  for (const format of ['CSV', 'XLSX'] as const) {
    const bytes = await exportDownload(page, format, language)
    const book = read(bytes, { type: 'buffer', raw: true })
    const data = utils.sheet_to_json<string[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '' })
    expect(data[0]).toEqual(oracle.headers); expect(data.slice(1)).toEqual(oracle.data)
    expect(data[0]).not.toContain(hiddenCaption)
  }
})


// #444: heading, columns, saved views, footer; one inset; dense rows.
for (const variant of variants) for (const width of [1440, 1280, 900, 390]) for (const language of ['en', 'cs'] as const) test(`#444 View panel order, inset and density ${width} ${language} ${variant}`, async ({ page }, info) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await applyVariant(page, variant); await gotoSDK(page, route); await settled(page)
  const trigger = page.getByRole('button', { name: copy.listView, exact: true })
  const menu = page.getByRole('dialog', { name: copy.listView, exact: true })
  if (variant === 'V1') {
    // A stored view adds a candidate row to the saved-views section.
    await trigger.click(); await menu.getByRole('button', { name: copy.savedViewsSaveNew, exact: true }).click()
    await page.getByRole('textbox', { name: copy.savedViewsName, exact: true }).fill('Order probe')
    await page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: copy.savedViewsName, exact: true }) }).getByRole('button', { name: copy.savedViewsConfirm, exact: true }).click()
    await expect(trigger).toBeFocused()
  }
  await trigger.focus(); await page.keyboard.press('Enter')
  await expectIdentity(menu, copy, variant, info)
  await menu.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
  const columns = menu.locator('[data-list-display-columns]')
  expect(await columns.getByRole('checkbox').count()).toBeGreaterThanOrEqual(6)
  await expect(columns.getByRole('checkbox').first()).toBeFocused()
  const layout = await menu.evaluate(node => {
    const get = (selector: string) => node.querySelector<HTMLElement>(selector)!
    const textLeft = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect().left }
    const body = get('[data-list-view-scroll]'), view = body.getBoundingClientRect()
    const saved = node.querySelector<HTMLElement>('[data-list-saved]')
    const blocks = [get('[data-list-display-heading]'), get('[data-list-display-columns]'), ...(saved ? [saved] : []), get('[data-list-display-footer]')]
    return {
      scrollTop: body.scrollTop,
      domOrder: blocks.slice(1).every((block, index) => !!(blocks[index].compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING)),
      // Body blocks may continue below the fold; the pinned heading and footer frame the scroll body.
      visualOrder: blocks[0].getBoundingClientRect().bottom <= view.top + .5 && blocks.at(-1)!.getBoundingClientRect().top >= view.bottom - .5
        && (!saved || saved.getBoundingClientRect().top >= blocks[1].getBoundingClientRect().bottom - .5),
      visibleRows: [...get('[data-list-display-columns]').children].filter(row => { const box = row.getBoundingClientRect(); return box.top >= view.top - .5 && box.bottom <= view.bottom + .5 }).length,
      lefts: {
        heading: textLeft(get('[data-list-display-heading]')),
        columnCheckbox: get('[data-list-display-columns] [role="checkbox"]').getBoundingClientRect().left,
        fixedColumn: get('[data-list-display-columns] [data-fixed] > span > span').getBoundingClientRect().left,
        footer: get('[data-list-display-footer] [role="checkbox"]').getBoundingClientRect().left,
        reset: textLeft(get('[data-list-display-footer] button:not([role="checkbox"])')),
        ...(saved ? { savedHeading: textLeft(saved.querySelector('p')!), savedView: textLeft(saved.querySelector('li span')!), saveNew: textLeft(saved.querySelector(':scope > button')!) } : {}),
      },
    }
  })
  console.log(`[#444] ${width}x900 ${language} ${variant}: ${layout.visibleRows} column rows fully visible`)
  await info.attach('view-panel-layout.json', { body: JSON.stringify(layout), contentType: 'application/json' })
  await page.screenshot({ path: `${output}/view-444-${width}-${language}-${variant}.png`, animations: 'disabled' })
  expect(layout.scrollTop).toBe(0)
  expect(layout.domOrder).toBe(true)
  expect(layout.visualOrder).toBe(true)
  expect(layout.visibleRows).toBeGreaterThanOrEqual(5)
  for (const [name, left] of Object.entries(layout.lefts)) expect(Math.abs(left - layout.lefts.heading), `${name} left edge`).toBeLessThanOrEqual(1)
  // Tab order: every stop follows the previous one in the panel until it wraps.
  const stops: { section: number; follows: boolean }[] = []
  await page.evaluate(() => { (window as unknown as { first444: Element | null; last444: Element | null }).first444 = (window as unknown as { last444: Element | null }).last444 = document.activeElement })
  for (let index = 0; index < 100; index++) {
    await page.keyboard.press('Tab')
    const stop = await page.evaluate(() => {
      const store = window as unknown as { first444: Element; last444: Element }, current = document.activeElement!
      if (current === store.first444) return null
      const follows = !!(store.last444.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING)
      store.last444 = current
      return { section: current.closest('[data-list-display-columns]') ? 0 : current.closest('[data-list-saved]') ? 1 : current.closest('[data-list-display-footer]') ? 2 : -1, follows }
    })
    if (!stop) break
    stops.push(stop)
  }
  expect(stops.every(stop => stop.follows)).toBe(true)
  expect(stops.map(stop => stop.section)).toEqual(stops.map(stop => stop.section).sort())
  expect([...new Set(stops.map(stop => stop.section))]).toEqual(variant === 'V1' ? [0, 1, 2] : [0, 2])
  await page.keyboard.press('Escape'); await expect(menu).toBeHidden(); await expect(trigger).toBeFocused()
})

// UI4-B contract: reference addon :97 + decoded :861–863.
for (const variant of variants) for (const width of [390, 900, 1280, 1440]) for (const language of ['en', 'cs'] as const) {
  test(`UI4-B B1 Reset lifecycle ${width} ${language} ${variant}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await applyVariant(page, variant); await gotoSDK(page, route); await settled(page)
    const headers = list(page).getByRole('columnheader'), defaults = await headers.allTextContents()
    const trigger = page.getByRole('button', { name: copy.listView, exact: true })
    await trigger.click()
    const menu = page.getByRole('dialog', { name: copy.listView })
    await expectIdentity(menu, copy, variant, info)
    await menu.locator('[data-list-display-columns]').getByRole('checkbox', { checked: true }).first().click()
    await menu.getByRole('checkbox', { name: copy.listDisplayCompact, exact: true }).click()
    await menu.getByRole('button', { name: copy.listDisplayReset, exact: true }).click()
    await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    await info.attach('reset-effect.json', { body: JSON.stringify({ openAfterReset: await menu.isVisible(), focused: await trigger.evaluate(node => document.activeElement === node) }), contentType: 'application/json' })
    await expect(menu).toBeHidden(); await expect(trigger).toBeFocused()
    await expect(headers).toHaveText(defaults)
    await expect(list(page).locator('[data-slot="data-table"]')).toHaveAttribute('data-list-density', 'comfortable')
    const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('workbase:list-prefs:v1:')))
    // V2 has no verified scope, so nothing is persisted; V1 stores the reset (default) density.
    if (variant === 'V1') { expect(stored).toHaveLength(1); expect(JSON.parse(stored[0][1]).density).toBe('default') } else expect(stored).toHaveLength(0)
    await reloadSDK(page); await settled(page); await expect(headers).toHaveText(defaults)
  })
  test(`UI4-B B2 Display geometry ${width} ${language} ${variant}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await applyVariant(page, variant); await gotoSDK(page, route); await settled(page)
    await page.getByRole('button', { name: copy.listView, exact: true }).click()
    const menu = page.getByRole('dialog', { name: copy.listView })
    await expectIdentity(menu, copy, variant, info)
    await menu.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    const geometry = await menu.evaluate(node => {
      const rect = node.getBoundingClientRect(), body = node.querySelector('[data-list-view-scroll]')!
      return { x: rect.x, right: rect.right, width: rect.width, viewport: innerWidth, minWidth: getComputedStyle(node).minWidth, maxWidth: getComputedStyle(node).maxWidth, bodyHeight: body.clientHeight, bodyScroll: body.scrollHeight, overflow: getComputedStyle(body).overflowY, windowScroll: document.documentElement.scrollWidth - innerWidth }
    })
    await info.attach('display-geometry.json', { body: JSON.stringify(geometry), contentType: 'application/json' })
    expect(geometry.width).toBeGreaterThanOrEqual(280); expect(geometry.width).toBeLessThanOrEqual(330)
    expect(geometry.x).toBeGreaterThanOrEqual(12); expect(geometry.viewport - geometry.right).toBeGreaterThanOrEqual(12)
    expect(geometry.bodyHeight).toBeLessThanOrEqual(330); expect(geometry.bodyScroll).toBeGreaterThan(geometry.bodyHeight); expect(geometry.overflow).toBe('auto'); expect(geometry.windowScroll).toBe(0)
  })
}

for (const variant of variants) for (const width of [390, 900, 1280, 1440]) for (const language of ['en', 'cs'] as const) test(`UI4-B B3 B4 B5 B6 fixed hidden order persistence and triggers ${width} ${language} ${variant}`, async ({ page }, info) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await applyVariant(page, variant); await gotoSDK(page, route); await settled(page)
  const trigger = page.getByRole('button', { name: copy.listView, exact: true })
  const exp = page.getByRole('button', { name: copy.listExport, exact: true })
  await page.mouse.move(0, 0)
  const style = async (control: Locator) => control.evaluate(node => {
    const css = getComputedStyle(node), box = node.getBoundingClientRect()
    return { variant: node.getAttribute('data-variant'), size: node.getAttribute('data-size'), height: box.height, background: css.backgroundColor, border: css.borderWidth, icon: node.querySelector('svg')!.getBoundingClientRect().height }
  })
  // One outer View trigger: compare its style with Export.
  const ds = await style(trigger), es = await style(exp)
  expect(await trigger.getAttribute('class')).toContain('hover:bg-accent')
  expect(ds.border).toBe('0px'); expect(es.border).toBe('0px')
  expect(ds.height).toBe(es.height); expect(ds.icon).toBe(es.icon)
  const headers = list(page).getByRole('columnheader'), initial = await headers.allTextContents()
  await trigger.click()
  const menu = page.getByRole('dialog', { name: copy.listView })
  await expectIdentity(menu, copy, variant, info)
  const fixed = menu.locator('[data-fixed]')
  await expect(fixed).toHaveCount(2)
  for (const row of await fixed.all()) { await expect(row.getByRole('checkbox')).toHaveCount(0); for (const button of await row.getByRole('button').all()) await expect(button).toBeDisabled() }
  await expect(fixed.first()).toContainText(initial[1]); await expect(fixed.last()).toContainText(initial.at(-1)!)
  const checks = menu.locator('[data-list-display-columns]').getByRole('checkbox')
  const caption = (await checks.nth(1).locator('..').textContent())!.trim()
  const col = menu.getByRole('checkbox', { name: caption, exact: true })
  await col.click(); await expect(col).not.toBeChecked()
  const up = menu.getByRole('button', { name: copy.listDisplayMoveUp.replace('{{column}}', caption), exact: true })
  await expect(up).toBeEnabled(); await up.focus(); await page.keyboard.press('Enter')
  const rowOrder = await menu.locator('[data-list-display-columns] > div').allTextContents()
  await expect(up).toBeDisabled()
  // Pointer moves the same hidden column down, keyboard moves it back up.
  const down = menu.getByRole('button', { name: copy.listDisplayMoveDown.replace('{{column}}', caption), exact: true })
  await down.click(); await up.focus(); await page.keyboard.press('Space')
  expect(await menu.locator('[data-list-display-columns] > div').allTextContents()).toEqual(rowOrder)
  await col.click(); await expect(col).toBeChecked()
  const reordered = [...initial]; [reordered[2], reordered[3]] = [reordered[3], reordered[2]]
  await expect(headers).toHaveText(reordered)
  const storage = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('workbase:list-prefs:v1:')))
  await info.attach('order-storage-effect.json', { body: JSON.stringify({ storage, reordered: await headers.allTextContents() }), contentType: 'application/json' })
  // V2 has no verified scope: order is in-memory only and is not persisted.
  expect(storage).toHaveLength(variant === 'V1' ? 1 : 0)
  await page.keyboard.press('Escape'); await reloadSDK(page); await settled(page)
  if (variant === 'V2') { await expect(headers).toHaveText(initial); return }
  await expect(headers).toHaveText(reordered)
  expect(JSON.parse(storage[0][1]).order).toHaveLength(10)
  // Other org/entity must not inherit the saved order; no production data is modified.
  const isolation = await page.evaluate(([key, raw]) => {
    const pieces = key.split(':'); const org = [...pieces]; org[org.length - 2] = 'org-b'
    const entity = [...pieces]; entity[entity.length - 1] = 'other'
    return { own: localStorage.getItem(key), org: localStorage.getItem(org.join(':')), entity: localStorage.getItem(entity.join(':')), raw }
  }, storage[0])
  expect(isolation.own).toBe(isolation.raw); expect(isolation.org).toBeNull(); expect(isolation.entity).toBeNull()
  await gotoSDK(page, '/o/org-a/e/team'); await settled(page)
  await expect(page.getByRole('link', { name: 'North team', exact: true })).toBeVisible()
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('workbase:list-prefs:v1:') && key.endsWith(':team')))).toEqual([])
  await gotoSDK(page, route); await settled(page); await expect(headers).toHaveText(reordered)
})

for (const language of ['en', 'cs'] as const) test(`UI4-B B9 real preview header bound 390 ${language}`, async ({ page }, info) => {
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width: 390, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route); await settled(page)
  await page.getByRole('checkbox', { name: copy.listSelectPage, exact: true }).check()
  await page.getByRole('button', { name: copy.listPrepareMessage, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: copy.listPrepareMessage, exact: true })
  await dialog.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
  const measurements = await dialog.evaluate(node => {
    const header = node.querySelector('[data-slot="dialog-header"]')!, footer = node.querySelector('[data-slot="mutation-footer"]')!, css = getComputedStyle(node)
    return { header: header.getBoundingClientRect().toJSON(), footer: footer.getBoundingClientRect().toJSON(), headerText: header.textContent, paddingTop: css.scrollPaddingTop, paddingBottom: css.scrollPaddingBottom, fallbackHeader: 128, fallbackPaddingTop: 144, paddingReserve: 144 - header.getBoundingClientRect().height, headerFallbackReserve: 128 - header.getBoundingClientRect().height }
  })
  expect(measurements.header.height).toBeLessThanOrEqual(128)
  await info.attach('B9-real-header.json', { body: JSON.stringify(measurements), contentType: 'application/json' })
})

for (const language of ['en', 'cs'] as const) test(`UI4-B B7 B8 canonical pairs 1280 ${language}`, async ({ page }, info) => {
  const { writeFileSync } = await import('node:fs')
  const copy = language === 'cs' ? cs : en
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.addInitScript(language => localStorage.setItem('console-language', language), language)
  await gotoSDK(page, route); await settled(page)
  const metrics = []
  for (const state of ['list', 'display', 'export'] as const) {
    if (state !== 'list') await page.getByRole('button', { name: state === 'display' ? copy.listView : copy.listExport, exact: true }).click()
    await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    const geometry = await page.evaluate(({ display, exp }) => {
      const rect = (node: Element | null) => node?.getBoundingClientRect().toJSON() ?? null
      const buttons = [...document.querySelectorAll('button')], trigger = (name: string) => buttons.find(b => b.textContent?.trim() === name) ?? null
      const pop = document.querySelector('[data-list-menu][role="dialog"][data-state="open"], [role="menu"][data-state="open"]')
      return { viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio }, triggers: { display: rect(trigger(display)), export: rect(trigger(exp)) }, popover: rect(pop), row: rect(document.querySelector('tbody tr')), inset: pop ? { left: pop.getBoundingClientRect().left, right: innerWidth - pop.getBoundingClientRect().right } : null, font: getComputedStyle(document.body).fontFamily, fonts: document.fonts.status }
    }, { display: copy.listView, exp: copy.listExport })
    expect(geometry.viewport).toEqual({ width: 1280, height: 900, dpr: 1 }); expect(geometry.fonts).toBe('loaded')
    if (state === 'export') { await expect(page.getByRole('menuitem', { name: copy.listExportCsv, exact: true })).toBeVisible(); await expect(page.getByRole('menuitem', { name: copy.listExportXlsx, exact: true })).toBeVisible() }
    const full = `${output}/sdk-1280-${language}-${state}.png`, crop = `${output}/sdk-1280-${language}-${state}-crop.png`
    await page.screenshot({ path: full, animations: 'disabled' })
    const target = state === 'list' ? list(page) : state === 'display' ? page.getByRole('dialog', { name: copy.listView, exact: true }) : page.getByRole('menu')
    await target.screenshot({ path: crop, animations: 'disabled' })
    metrics.push({ language, state, commit: provenanceSHA(), geometry, full, crop })
    if (state !== 'list') await page.keyboard.press('Escape')
  }
  writeFileSync(`${output}/pairs-sdk-${language}.json`, JSON.stringify(metrics, null, 2))
  await info.attach('pairs-sdk.json', { body: JSON.stringify(metrics), contentType: 'application/json' })
})

// B10 owns its seed lifetime: this display supplement uses the multi-page
// extension (47 + 100 + 101 + 205 = 453), including in a focused grep run.
test.describe('UI4 B10 multi-page 453 display supplement', () => {
  test.beforeAll(async () => {
    await stop?.(); stop = undefined
    stop = await setup({ worker: 'list-v2-worker.ts', seed: 'list-v2-export-multi-seed.ts' })
  })
  const states = [
    { width: 390, height: 844, language: 'en' },
    { width: 390, height: 844, language: 'cs' },
    { width: 360, height: 800, language: 'cs' },
    ...[390, 900, 1280, 1440].flatMap(width => ['en', 'cs'].map(language => ({ width, height: 900, language }))),
  ]
  for (const variant of variants) for (const { width, height, language } of states) test(`label containment ${width}x${height} ${language} ${variant}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    // Same sequence as ui3-display-<language>-<width>-open.png: export, Escape, Columns.
    await applyVariant(page, variant); await gotoSDK(page, route); await settled(page)
    await expect(footer(page).locator('[data-list-range]')).toHaveText(copy.listRangeTotal.replace('{{start}}', '1').replace('{{end}}', '10').replace('{{total}}', '453'))
    await page.getByRole('button', { name: copy.listExport, exact: true }).click()
    await expect(page.getByRole('menu')).toBeVisible(); await page.keyboard.press('Escape')
    await page.getByRole('button', { name: copy.listView, exact: true }).click()
    const menu = page.getByRole('dialog', { name: copy.listView })
    await expectIdentity(menu, copy, variant, info)
    await menu.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    const measurement = await menu.evaluate(node => {
      const grid = node.querySelector('[data-list-display-columns]')!, css = getComputedStyle(grid)
      const rect = (element: Element) => element.getBoundingClientRect().toJSON()
      return { viewport: { width: innerWidth, height: innerHeight }, fixtureTotal: 453, columnCount: grid.children.length,
        grid: { rect: rect(grid), gridTemplateRows: css.gridTemplateRows, gridAutoRows: css.gridAutoRows, height: css.height, maxHeight: css.maxHeight, clientHeight: grid.clientHeight, scrollHeight: grid.scrollHeight, overflowY: css.overflowY },
        rows: [...grid.children].map(row => {
          const label = row.querySelector('label > span, :scope > span > span:last-child')! as HTMLElement
          const checkbox = row.querySelector('[role="checkbox"]')
          const style = getComputedStyle(row)
          return { text: label.textContent, row: rect(row), label: rect(label), labelScrollHeight: label.scrollHeight, labelClientHeight: label.clientHeight,
            checkbox: checkbox ? rect(checkbox) : null, arrows: [...row.querySelectorAll('[data-move]')].map(rect),
            style: { height: style.height, minHeight: style.minHeight, maxHeight: style.maxHeight, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom } }
        }) }
    })
    record('b10Measurements', `${width}x${height}-${language}-${variant}`, measurement)
    const { readFileSync, writeFileSync } = await import('node:fs')
    const manifest = JSON.parse(readFileSync(`${output}/manifest.json`, 'utf8'))
    writeFileSync(`${output}/measure.json`, JSON.stringify(manifest.b10Measurements, null, 2))
    await info.attach('B10-measure.json', { body: JSON.stringify(measurement, null, 2), contentType: 'application/json' })
    await page.screenshot({ path: `${output}/b10-${width}x${height}-${language}-${variant}.png`, animations: 'disabled' })
    expect(measurement.columnCount).toBe(11)
    expect(measurement.rows.map(row => row.text)).toContain(fieldCaption('status', language))
    const check = expect.configure({ soft: true })
    for (const [index, row] of measurement.rows.entries()) {
      const reason = `${width}x${height} ${language}: ${row.text}`
      check(row.label.top, `${reason}: label top contained`).toBeGreaterThanOrEqual(row.row.top - .5)
      check(row.label.bottom, `${reason}: label bottom contained`).toBeLessThanOrEqual(row.row.bottom + .5)
      check(row.label.left, `${reason}: label left contained`).toBeGreaterThanOrEqual(row.row.left - .5)
      check(row.label.right, `${reason}: label right contained`).toBeLessThanOrEqual(row.row.right + .5)
      if (index) check(measurement.rows[index - 1].row.bottom, `${reason}: adjacent rows`).toBeLessThanOrEqual(row.row.top + .5)
      for (const control of [row.checkbox, ...row.arrows].filter(Boolean)) {
        check(control!.top, `${reason}: control top`).toBeGreaterThanOrEqual(row.row.top - .5)
        check(control!.bottom, `${reason}: control bottom`).toBeLessThanOrEqual(row.row.bottom + .5)
        check((control!.top + control!.bottom) / 2, `${reason}: control center lower`).toBeGreaterThanOrEqual(row.row.top)
        check((control!.top + control!.bottom) / 2, `${reason}: control center upper`).toBeLessThanOrEqual(row.row.bottom)
      }
    }
  })
})

// B7 presentation uses a real authorized total larger than the current page.
test.describe('UI4 B7 export presentation', () => {
  test.beforeAll(async () => {
    await stop?.(); stop = undefined
    stop = await setup({ worker: 'list-v2-worker.ts', seed: 'list-v2-export-multi-seed.ts' })
  })
  for (const width of [390, 900, 1280, 1440]) for (const language of ['en', 'cs'] as const) test(`summary and icons ${width} ${language}`, async ({ page }, info) => {
    const copy = language === 'cs' ? cs : en
    await page.setViewportSize({ width, height: 900 })
    await page.addInitScript(language => localStorage.setItem('console-language', language), language)
    await gotoSDK(page, route); await settled(page)
    const range = (await footer(page).locator('[data-list-range]').textContent())!
    const total = Number(range.match(/\d+/g)![2])
    expect(total).toBe(453)
    const entity = (await page.locator('h1').textContent())!.trim()
    const title = language === 'cs' ? 'Export aktuálního přehledu' : 'Export current view'
    const description = language === 'cs'
      ? `${total} záznamů (${entity}) podle aktuálních filtrů a řazení. Zahrne zobrazené sloupce a celé ID.`
      : `${total} records (${entity}) with current filters and sort. Includes visible columns and full ID.`
    const trigger = page.getByRole('button', { name: copy.listExport, exact: true })
    await trigger.focus(); await page.keyboard.press('ArrowDown')
    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await menu.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    const measurement = await menu.evaluate(node => {
      const rect = (element: Element) => element.getBoundingClientRect().toJSON()
      const header = node.querySelector('[data-list-export-summary]')
      return { menu: rect(node), viewport: { width: innerWidth, height: innerHeight }, clientWidth: node.clientWidth, scrollWidth: node.scrollWidth, clientHeight: node.clientHeight, scrollHeight: node.scrollHeight,
        summary: header ? { text: header.textContent, rect: rect(header), title: header.querySelector('[data-export-title]')?.textContent, description: header.querySelector('p')?.textContent } : null,
        items: [...node.querySelectorAll('[role="menuitem"]')].map(item => ({ text: item.textContent, rect: rect(item), icons: [...item.querySelectorAll('svg')].map(icon => ({ rect: rect(icon), hidden: icon.getAttribute('aria-hidden') })) })),
        content: [...node.querySelectorAll('[data-export-title], p, [role="menuitem"]')].map(element => ({ rect: rect(element), clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight })) }
    })
    record('b7Measurements', `${width}-${language}`, { ...measurement, footer: range, total, pageLength: await list(page).locator('tbody tr').count(), entity })
    await info.attach('B7-presentation.json', { body: JSON.stringify(measurement, null, 2), contentType: 'application/json' })
    await page.screenshot({ path: `${output}/b7-${width}-${language}.png`, animations: 'disabled' })
    if (width === 1280) await menu.screenshot({ path: `${output}/b7-1280-${language}-crop.png`, animations: 'disabled' })
    // Record runtime effect before any assertion, including mutant failures.
    expect(measurement.summary, 'non-interactive summary header').not.toBeNull()
    expect(measurement.summary!.title).toBe(title)
    expect(measurement.summary!.description, 'authorized footer total, never page length').toBe(description)
    await expect(menu.getByRole('menuitem')).toHaveText([copy.listExportXlsx, copy.listExportCsv])
    await expect(menu.getByRole('menuitem').first()).toBeFocused()
    expect(measurement.menu.left).toBeGreaterThanOrEqual(12)
    expect(measurement.menu.right).toBeLessThanOrEqual(width - 12)
    expect(measurement.menu.top).toBeGreaterThanOrEqual(0)
    expect(measurement.menu.bottom).toBeLessThanOrEqual(900)
    expect(measurement.scrollWidth).toBeLessThanOrEqual(measurement.clientWidth)
    expect(measurement.scrollHeight).toBeLessThanOrEqual(measurement.clientHeight)
    for (const element of measurement.content) {
      expect(element.rect.left).toBeGreaterThanOrEqual(measurement.menu.left)
      expect(element.rect.right).toBeLessThanOrEqual(measurement.menu.right)
      expect(element.rect.top).toBeGreaterThanOrEqual(measurement.menu.top)
      expect(element.rect.bottom).toBeLessThanOrEqual(measurement.menu.bottom)
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth)
      expect(element.scrollHeight).toBeLessThanOrEqual(element.clientHeight)
    }
    for (const item of measurement.items) { expect(item.icons).toHaveLength(1); expect(item.icons[0].hidden).toBe('true'); expect(item.icons[0].rect.width).toBeGreaterThan(0) }
    await page.keyboard.press('Escape'); await expect(menu).toBeHidden(); await expect(trigger).toBeFocused()
    await page.getByRole('checkbox', { name: copy.listSelectPage, exact: true }).check()
    await trigger.click()
    await expect(menu.getByRole('menuitem')).toHaveText([copy.listExportXlsx, copy.listExportCsv, `${copy.listExportSelection.replace('{{count}}', '10')} — ${copy.listExportCsv}`, `${copy.listExportSelection.replace('{{count}}', '10')} — ${copy.listExportXlsx}`])
    for (const item of await menu.getByRole('menuitem').all()) await expect(item.locator('svg[aria-hidden="true"]')).toHaveCount(1)
    await expect(menu.locator('[data-list-export-summary] p')).toHaveText(description)
    await page.keyboard.press('Escape'); await expect(trigger).toBeFocused()
  })
})
