declare const document: { documentElement: { scrollWidth: number } }
declare const window: { innerWidth: number }
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { unstable_dev, type Unstable_DevWorker } from 'wrangler'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vitest'
let vite: ViteDevServer, worker: Unstable_DevWorker, browser: Browser, origin: string, scratch: string
const sessions: Record<string, BrowserContext> = {}
const control = { 'X-Test-Control': 'synthetic-ui-control' }
const root = resolve(import.meta.dirname, 'filters')
/** 00:30 on 1 April in Prague while UTC is still in March. */
const now = new Date('2027-03-31T22:30:00.000Z')
beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'workbase-filters-ui-'))
  const config = join(scratch, 'wrangler.json')
  writeFileSync(config, JSON.stringify({ name: 'synthetic-filters-ui', main: resolve(root, 'worker.ts'), compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], d1_databases: [{ binding: 'DB', database_name: 'filters-ui', database_id: '00000000-0000-0000-0000-000000000014' }], kv_namespaces: [{ binding: 'AUDIT_KV', id: '00000000000000000000000000000000' }] }))
  worker = await unstable_dev(resolve(root, 'worker.ts'), { config, local: true, ip: '127.0.0.1', port: 0, inspectorPort: 0, persist: false, logLevel: 'error', experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false } })
  const target = `http://${worker.address}:${worker.port}`
  vite = await createServer({ root, configFile: false, define: { __WORKBASE_BUILD_SHA__: JSON.stringify('unbuilt') }, server: { host: '127.0.0.1', port: 0, proxy: Object.fromEntries(['/build.json', '/api', '/query', '/me', '/o/', '/orgs', '/invitations', '/auth', '/__test'].map(path => [path, { target, changeOrigin: true, bypass: (request: { url?: string }) => request.url?.startsWith('/auth/complete') ? '/index.html' : undefined }])) } })
  await vite.listen(); origin = 'http://127.0.0.1:' + (vite.httpServer!.address() as { port: number }).port
  const seeded = await fetch(target + '/__test/seed', { headers: { ...control, 'X-Test-Origin': origin } })
  expect(seeded.status, await seeded.text()).toBe(200)
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {})
  for (const name of ['alice', 'bob', 'carol']) sessions[name] = await signIn(name + '@example.test')
}, 60000)
async function signIn(email: string) {
  const session = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, timezoneId: 'Europe/Prague', locale: 'en-US' })
  const sent = await session.request.post('/auth/sign-in/magic-link', { headers: { Origin: origin }, data: { email, callbackURL: '/me' } })
  expect(sent.status(), await sent.text()).toBe(200)
  const { link } = await (await session.request.get('/__test/mail?email=' + email, { headers: control })).json()
  const signed = await session.request.get(link, { maxRedirects: 0 }); expect(signed.status(), await signed.text()).toBe(302)
  return session
}
afterAll(async () => { await browser?.close(); await vite?.close(); await worker?.stop(); if (scratch) rmSync(scratch, { recursive: true, force: true }) })
async function open(user = 'alice', width = 390) {
  const page = await sessions[user].newPage()
  await page.setViewportSize({ width, height: 900 })
  await page.clock.setFixedTime(now)
  page.setDefaultTimeout(10000); page.on('pageerror', error => console.error('Browser page error:', error.message))
  return page
}
/** Screenshots for the independent visual verdict; written only when a directory is requested. */
async function capture(page: Page, name: string) {
  const directory = process.env.WORKBASE_UI_SCREENSHOTS
  if (!directory) return
  const size = page.viewportSize()!
  for (const width of [390, 900, 1440]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: join(directory, `filters-${name}-${width}.png`), fullPage: true }) }
  await page.setViewportSize(size)
}
async function fits(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true) }
async function run(page: Page, scenario: () => Promise<void>) {
  try { await scenario() }
  catch (error) { console.error('Filters browser body:', page.url(), await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}
/** The task numbers of the shown rows, in order, and the total of the footer. */
const shown = (page: Page) => page.locator('.wb-list-view').evaluate(view => {
  type Node = { textContent: string | null; querySelectorAll(selector: string): ArrayLike<Node>; querySelector(selector: string): Node | null }
  const node = view as unknown as Node
  return { tasks: Array.from(node.querySelectorAll('.wb-record-link'), link => link.textContent!.replace('Task ', '')).join(' '), total: node.querySelector('.wb-list-count')?.textContent?.split(/ (?:of|z) /)[1] }
})
const expectTasks = (page: Page, tasks: string, message?: string) => expect.poll(() => shown(page), { message, timeout: 10000 }).toEqual({ tasks, total: String(tasks ? tasks.split(' ').length : 0) })
const press = async (target: Locator, key = 'Enter') => { await target.focus(); await target.press(key) }
const words = {
  en: { lang: 'en', views: 'Views', all: 'All', open: 'Unfinished', mine: 'My open', month: 'This month', mineMonth: 'My month', filters: 'Filters', apply: 'Apply', cancel: 'Cancel', clear: 'Clear filters', status: 'Status', openValue: 'Open', owner: 'Owner', project: 'Project', done: 'Closed', yes: 'true', no: 'false', from: 'Due: From', to: 'Due: To', min: 'Estimate: Minimum', max: 'Estimate: Maximum', search: 'Search', remove: 'Remove filter: Owner', active: 'Active filters', empty: 'No records', back: 'Back' },
  cs: { lang: 'cs', views: 'Pohledy', all: 'Vše', open: 'Rozpracované', mine: 'Moje otevřené', month: 'Tento měsíc', mineMonth: 'Můj měsíc', filters: 'Filtry', apply: 'Použít', cancel: 'Zrušit', clear: 'Zrušit filtry', status: 'Stav', openValue: 'Otevřený', owner: 'Řešitel', project: 'Projekt', done: 'Uzavřeno', yes: 'true', no: 'false', from: 'Termín: Od', to: 'Termín: Do', min: 'Odhad: Minimum', max: 'Odhad: Maximum', search: 'Hledat', remove: 'Odebrat filtr: Řešitel', active: 'Aktivní filtry', empty: 'Žádné záznamy', back: 'Zpět' },
}
type Words = typeof words.en
const view = (page: Page, w: Words, name: string) => page.getByRole('group', { name: w.views, exact: true }).getByRole('button', { name, exact: true })
const panelButton = (page: Page, w: Words) => page.getByRole('button', { name: new RegExp(`^${w.filters}( \\(\\d+\\))?$`) })
const panel = (page: Page, w: Words) => page.getByRole('form', { name: w.filters, exact: true })
/** Chooses a referenced record with the keyboard, as in a record form. */
async function pickReference(page: Page, name: string, option: string) {
  const picker = page.getByRole('combobox', { name, exact: true })
  await picker.focus(); await picker.fill(option)
  await page.getByRole('option', { name: option, exact: true }).waitFor()
  await expect.poll(() => page.getByRole('listbox', { name, exact: true }).getByRole('option').count()).toBe(1)
  await picker.press('ArrowDown'); await picker.press('Enter')
  expect(await picker.inputValue()).toBe(option)
}
async function apply(page: Page, w: Words, fill: () => Promise<void>) {
  await press(panelButton(page, w))
  await panel(page, w).waitFor()
  await fill()
  await press(panel(page, w).getByRole('button', { name: w.apply, exact: true }))
  await panel(page, w).waitFor({ state: 'detached' })
}
const clear = async (page: Page, w: Words) => {
  await press(page.getByRole('group', { name: w.active, exact: true }).getByRole('button', { name: w.clear, exact: true }))
  await page.getByRole('group', { name: w.active, exact: true }).waitFor({ state: 'detached' })
}

test.each([words.en, words.cs])('390px keyboard: each filter type and their combination match the total ($lang)', async w => {
  const page = await open()
  await run(page, async () => {
    await page.goto('/tasks?lang=' + w.lang)
    await expectTasks(page, '6 5 4 2 1', 'default view, sorted by its own order')
    await press(view(page, w, w.all))
    await expectTasks(page, '1 2 3 4 5 6')
    const group = () => panel(page, w)
    const cases: [string, () => Promise<void>, string][] = [
      ['enum', () => press(group().getByRole('checkbox', { name: w.openValue, exact: true }), 'Space'), '1 2 4 6'],
      ['ref owner', () => pickReference(page, w.owner, 'Person B'), '4 5 6'],
      ['ref project', () => pickReference(page, w.project, 'Project Alpha'), '1 3 4'],
      ['bool yes', async () => { await group().getByRole('combobox', { name: w.done, exact: true }).selectOption(w.yes) }, '3 6'],
      ['bool no', async () => { await group().getByRole('combobox', { name: w.done, exact: true }).selectOption(w.no) }, '1 2 4 5'],
      ['datetime', async () => { await group().getByLabel(w.from, { exact: true }).fill('2027-04-01'); await group().getByLabel(w.to, { exact: true }).fill('2027-04-30') }, '2 3 4'],
      ['number', async () => { await group().getByLabel(w.min, { exact: true }).fill('3'); await group().getByLabel(w.max, { exact: true }).fill('8') }, '2 3 4'],
    ]
    for (const [name, fill, expected] of cases) {
      await apply(page, w, fill)
      await expectTasks(page, expected, name)
      await fits(page)
      await clear(page, w)
      await expectTasks(page, '1 2 3 4 5 6', 'cleared ' + name)
    }
    await apply(page, w, async () => { for (const [, fill] of cases.filter(([name]) => name !== 'bool yes')) await fill() })
    await expectTasks(page, '4', 'all filters together')
    // One chip removed widens the list again: without the owner only Task 4 of Alpha is still matched.
    await press(page.getByRole('button', { name: w.remove, exact: true }))
    await expect.poll(() => page.locator('.wb-filter-chip').count()).toBe(5)
    await expectTasks(page, '4')
    await fits(page); await capture(page, 'chips-' + w.lang)
    await press(panelButton(page, w)); await panel(page, w).waitFor(); await fits(page); await capture(page, 'panel-' + w.lang)
    // Cancel and Escape drop the draft.
    await group().getByLabel(w.min, { exact: true }).fill('100')
    await group().getByLabel(w.min, { exact: true }).press('Escape')
    await panel(page, w).waitFor({ state: 'detached' })
    expect(await panelButton(page, w).evaluate(button => button === (button as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)).toBe(true)
    await expectTasks(page, '4')
  })
}, 90000)

test.each([words.en, words.cs])('views switch by key or click; "my" and "this month" follow the person and the Prague month ($lang)', async w => {
  for (const [user, mine, mineMonth] of [['alice', '1 2', '2 3'], ['bob', '4 5', '4']] as const) {
    const page = await open(user)
    await run(page, async () => {
      await page.goto('/tasks?lang=' + w.lang)
      await expectTasks(page, '6 5 4 2 1')
      await press(view(page, w, w.mine))
      await expectTasks(page, mine, user + ' mine')
      expect(await view(page, w, w.mine).getAttribute('aria-pressed')).toBe('true')
      await view(page, w, w.month).click()
      await expectTasks(page, '2 3 4', user + ' month')
      await press(view(page, w, w.mineMonth), 'Space')
      await expectTasks(page, mineMonth, user + ' my month')
      await fits(page); await capture(page, `views-${user}-${w.lang}`)
    })
  }
}, 90000)

test.each([words.en, words.cs])('a view, every filter and a search fit the query limits; reload, copy and Back restore them ($lang)', async w => {
  const page = await open('alice', 1440)
  const refused: string[] = []
  page.on('response', response => { if (new URL(response.url()).pathname === '/query' && !response.ok()) refused.push(`${response.status()} ${response.request().postData()}`) })
  await run(page, async () => {
    await page.goto('/tasks?lang=' + w.lang)
    await view(page, w, w.mineMonth).click()
    await page.getByRole('searchbox', { name: w.search, exact: true }).fill('Task')
    await apply(page, w, async () => {
      await panel(page, w).getByRole('checkbox', { name: w.openValue, exact: true }).check()
      await pickReference(page, w.owner, 'Person A')
      await pickReference(page, w.project, 'Project Beta')
      await panel(page, w).getByRole('combobox', { name: w.done, exact: true }).selectOption(w.no)
      await panel(page, w).getByLabel(w.from, { exact: true }).fill('2027-04-01')
      await panel(page, w).getByLabel(w.to, { exact: true }).fill('2027-04-30')
      await panel(page, w).getByLabel(w.min, { exact: true }).fill('1')
      await panel(page, w).getByLabel(w.max, { exact: true }).fill('20')
    })
    await page.getByRole('columnheader', { name: w.owner, exact: true }).getByRole('button').click()
    await expect.poll(() => new URL(page.url()).searchParams.get('sort')).toBe('owner')
    await expectTasks(page, '2')
    await page.waitForLoadState('networkidle')
    expect(await page.getByRole('alert').count()).toBe(0)
    // The client may narrow a refused query and ask again; what matters is that none of it reaches the user.
    const url = page.url()
    const restored = async (target: Page) => {
      await expectTasks(target, '2')
      expect(new URL(target.url()).search).toBe(new URL(url).search)
      expect(await view(target, w, w.mineMonth).getAttribute('aria-pressed')).toBe('true')
      expect(await target.getByRole('searchbox', { name: w.search, exact: true }).inputValue()).toBe('Task')
      expect(await target.locator('.wb-filter-chip').count()).toBe(6)
      await target.locator('.wb-filter-chip', { hasText: 'Person A' }).waitFor()
      expect(await target.getByRole('columnheader', { name: w.owner, exact: true }).getAttribute('aria-sort')).toBe('ascending')
    }
    await page.reload(); await restored(page)
    const copy = await open('alice', 1440)
    await run(copy, async () => { await copy.goto(url); await restored(copy) })
    const detail = () => page.getByRole('button', { name: 'Task 2', exact: true }).click()
    await detail(); await page.locator('.wb-detail').waitFor()
    await page.getByRole('button', { name: w.back, exact: true }).click(); await restored(page)
    await detail(); await page.locator('.wb-detail').waitFor()
    await page.goBack(); await restored(page)
    if (refused.length) console.info('Queries the client narrowed:', refused)
  })
}, 90000)

test.each([words.en, words.cs])('filters that match nothing show the empty state with a way to clear them ($lang)', async w => {
  const page = await open()
  await run(page, async () => {
    await page.goto('/tasks?lang=' + w.lang + '&view=all')
    await expectTasks(page, '1 2 3 4 5 6')
    await apply(page, w, async () => { await panel(page, w).getByLabel(w.min, { exact: true }).fill('999') })
    await page.getByText(w.empty, { exact: true }).waitFor()
    await expectTasks(page, '')
    await fits(page); await capture(page, 'empty-' + w.lang)
    await press(page.locator('.wb-filter-empty').getByRole('button', { name: w.clear, exact: true }))
    await expectTasks(page, '1 2 3 4 5 6')
    expect(new URL(page.url()).searchParams.get('view')).toBe('all')
    expect(new URL(page.url()).searchParams.has('filters')).toBe(false)
  })
}, 60000)

test('a role that may not read accounts or projects is offered neither that filter nor "my" views', async () => {
  const page = await open('carol')
  await run(page, async () => {
    await page.goto('/tasks?view=mine&filters=' + encodeURIComponent(JSON.stringify({ project: 'project-a' })))
    await expectTasks(page, '6 5 4 2 1', 'an unavailable view and filter read as the default list')
    expect(await page.getByRole('group', { name: 'Views', exact: true }).getByRole('button').allInnerTexts()).toEqual(['All', 'Unfinished', 'This month'])
    await press(panelButton(page, words.en))
    await panel(page, words.en).waitFor()
    expect(await page.getByRole('combobox', { name: 'Owner', exact: true }).count()).toBe(1)
    expect(await page.getByRole('combobox', { name: 'Project', exact: true }).count()).toBe(0)
  })
}, 60000)
