type Measured = { textContent: string | null; children: ArrayLike<Measured>; clientWidth: number; getBoundingClientRect(): { x: number; width: number; height: number } }
declare const document: { documentElement: { scrollWidth: number }; querySelector(selector: string): Measured | null; querySelectorAll(selector: string): ArrayLike<Measured> }
declare const window: { innerWidth: number }
declare function getComputedStyle(element: Measured): Record<string, string>
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { unstable_dev, type Unstable_DevWorker } from 'wrangler'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vitest'
let vite: ViteDevServer, worker: Unstable_DevWorker, browser: Browser, context: BrowserContext, origin: string, scratch: string
const control = { 'X-Test-Control': 'synthetic-ui-control' }
const root = resolve(import.meta.dirname, 'relation')
beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'workbase-relation-ui-'))
  const config = join(scratch, 'wrangler.json')
  writeFileSync(config, JSON.stringify({ name: 'synthetic-relation-ui', main: resolve(root, 'worker.ts'), compatibility_date: '2026-08-01', compatibility_flags: ['nodejs_compat'], d1_databases: [{ binding: 'DB', database_name: 'relation-ui', database_id: '00000000-0000-0000-0000-000000000013' }], kv_namespaces: [{ binding: 'AUDIT_KV', id: '00000000000000000000000000000000' }] }))
  worker = await unstable_dev(resolve(root, 'worker.ts'), { config, local: true, ip: '127.0.0.1', port: 0, inspectorPort: 0, persist: false, logLevel: 'error', experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false } })
  const target = `http://${worker.address}:${worker.port}`
  vite = await createServer({ root, configFile: false, define: { __WORKBASE_BUILD_SHA__: JSON.stringify('unbuilt') }, server: { host: '127.0.0.1', port: 0, proxy: Object.fromEntries(['/build.json', '/api', '/query', '/me', '/o/', '/orgs', '/invitations', '/auth', '/__test'].map(path => [path, { target, changeOrigin: true, bypass: (request: { url?: string }) => request.url?.startsWith('/auth/complete') ? '/index.html' : undefined }])) } })
  await vite.listen(); origin = 'http://127.0.0.1:' + (vite.httpServer!.address() as { port: number }).port
  const seeded = await fetch(target + '/__test/seed', { headers: { ...control, 'X-Test-Origin': origin } })
  expect(seeded.status, await seeded.text()).toBe(200)
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {})
  context = await signIn('staff@example.test')
}, 60000)
async function signIn(email: string) {
  const session = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 } })
  const sent = await session.request.post('/auth/sign-in/magic-link', { headers: { Origin: origin }, data: { email, callbackURL: '/me' } })
  expect(sent.status(), await sent.text()).toBe(200)
  const { link } = await (await session.request.get('/__test/mail?email=' + email, { headers: control })).json()
  const signed = await session.request.get(link, { maxRedirects: 0 }); expect(signed.status(), await signed.text()).toBe(302)
  return session
}
afterAll(async () => { await browser?.close(); await vite?.close(); await worker?.stop(); if (scratch) rmSync(scratch, { recursive: true, force: true }) })
const stored = async (name: string) => (await context.request.get('/__test/contact?name=' + encodeURIComponent(name), { headers: control })).json()
async function fits(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true) }
/** Screenshots for the independent visual verdict; written only when a directory is requested. */
async function capture(page: Page, name: string) {
  const directory = process.env.WORKBASE_UI_SCREENSHOTS
  if (!directory) return
  for (const width of [390, 1440]) { await page.setViewportSize({ width, height: 900 }); await page.screenshot({ path: join(directory, `relation-${name}-${width}.png`), fullPage: true }) }
  await page.setViewportSize({ width: 390, height: 844 })
}
async function open() {
  const page = await context.newPage()
  page.setDefaultTimeout(10000); page.on('pageerror', error => console.error('Browser page error:', error.message))
  return page
}
async function visibleText(page: Page) { return page.locator('main').innerText() }

test('a 25-row list loads every reference label with its one list query', async () => {
  const page = await open(), calls: string[] = []
  page.on('request', request => { const path = new URL(request.url()).pathname; if (/^\/(api|query)(\/|$)/.test(path)) calls.push(path) })
  try {
    await page.goto('/contacts'); await page.getByRole('button', { name: 'Contact 25', exact: true }).waitFor()
    await page.waitForLoadState('networkidle')
    expect(calls).toEqual(['/query'])
    expect(await page.locator('.wb-list-item').count()).toBe(25)
    expect(await page.getByText('Alpha Example', { exact: true }).count()).toBe(24)
    expect(await page.getByText('Unavailable', { exact: true }).count()).toBe(1)
    expect(await visibleText(page)).not.toMatch(/company-|Withheld/)
    await fits(page); await capture(page, 'list')
  } finally { await page.close() }
}, 60000)

test('390px keyboard: create, edit and clear a relation against the Worker and D1', async () => {
  const page = await open()
  try {
    await page.goto('/contacts/new')
    await page.getByLabel('Name', { exact: true }).fill('Related contact')
    const picker = page.getByRole('combobox', { name: 'Company', exact: true })
    await picker.focus(); await page.getByRole('option', { name: 'Beta Example', exact: true }).waitFor()
    // Scoped to the picker: the shell's language select has options too.
    expect(await page.getByRole('listbox', { name: 'Company', exact: true }).getByRole('option').allInnerTexts()).toEqual(['Alpha Example', 'Beta Example'])
    await picker.fill('Bet'); await page.getByRole('option', { name: 'Alpha Example', exact: true }).waitFor({ state: 'detached' })
    await page.getByRole('option', { name: 'Beta Example', exact: true }).waitFor(); await fits(page); await capture(page, 'form')
    await picker.press('ArrowDown')
    expect(await page.getByRole('option', { name: 'Beta Example', exact: true }).getAttribute('aria-selected')).toBe('true')
    await capture(page, 'form-highlighted'); await picker.press('Enter')
    expect(await picker.inputValue()).toBe('Beta Example')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('button', { name: 'Beta Example', exact: true }).waitFor(); await fits(page); await capture(page, 'detail')
    expect(await stored('Related contact')).toMatchObject({ company: 'company-b' })
    const detail = page.url()
    await page.getByRole('button', { name: 'Beta Example', exact: true }).click()
    await page.getByRole('heading', { name: 'Company detail', exact: true }).waitFor()

    await page.goto(detail); await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await picker.focus(); await page.getByRole('option', { name: 'Alpha Example', exact: true }).waitFor()
    await picker.press('ArrowDown'); await picker.press('Enter')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('button', { name: 'Alpha Example', exact: true }).waitFor()
    expect(await stored('Related contact')).toMatchObject({ company: 'company-a' })

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('button', { name: 'Clear value: Company', exact: true }).focus(); await page.keyboard.press('Enter')
    expect(await picker.inputValue()).toBe('')
    await picker.press('Escape'); expect(await picker.getAttribute('aria-expanded')).toBe('false')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Contact detail', exact: true }).waitFor()
    await expect.poll(() => stored('Related contact')).toMatchObject({ company: null })
  } catch (error) { console.error('Relation browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test('an unreadable reference reads as unavailable and survives an unrelated edit, also in Czech', async () => {
  const page = await open()
  try {
    await page.goto('/contacts/contact-2'); await page.getByText('Unavailable', { exact: true }).waitFor()
    expect(await visibleText(page)).not.toMatch(/company-|Withheld/)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const picker = page.getByRole('combobox', { name: 'Company', exact: true })
    await expect.poll(() => picker.inputValue()).toBe('Unavailable')
    await fits(page); await capture(page, 'edit-unavailable')
    await page.getByLabel('Name', { exact: true }).fill('Contact 02 renamed')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Contact detail', exact: true }).waitFor()
    expect(await stored('Contact 02 renamed')).toMatchObject({ company: 'company-hidden' })

    await page.goto('/contacts/contact-2?lang=cs'); await page.getByText('Nedostupné', { exact: true }).waitFor(); await fits(page)
    await page.getByRole('button', { name: 'Upravit', exact: true }).click()
    const czech = page.getByRole('combobox', { name: 'Firma', exact: true })
    await czech.focus(); await czech.fill('zzz'); await page.getByText('Žádné výsledky', { exact: true }).waitFor(); await fits(page); await capture(page, 'czech-no-results')
  } catch (error) { console.error('Relation browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

const booking = async (title: string) => (await context.request.get('/__test/booking?title=' + encodeURIComponent(title), { headers: control })).json()
/** The signed-in session in a zone that is never UTC, with a fixed order of the date segments. */
async function zoned() {
  const local = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, timezoneId: 'Europe/Prague', locale: 'en-US', storageState: { cookies: (await context.storageState()).cookies, origins: [] } })
  const page = await local.newPage()
  page.setDefaultTimeout(10000); page.on('pageerror', error => console.error('Browser page error:', error.message))
  return { page, close: () => local.close() }
}

test('390px keyboard in Europe/Prague: create, edit and clear a datetime, boolean and long text against the Worker and D1', async () => {
  const { page, close } = await zoned()
  try {
    await page.goto('/bookings/new')
    await page.getByLabel('Title', { exact: true }).fill('Typed booking')
    const starts = page.getByLabel('Starts', { exact: true }), paid = page.getByRole('checkbox', { name: 'Paid', exact: true })
    await starts.focus()
    await page.keyboard.type('12232026'); await page.keyboard.press('Tab'); await page.keyboard.type('0130p')
    expect(await starts.inputValue()).toBe('2026-12-23T13:30')
    await page.getByLabel('Seats', { exact: true }).fill('12345')
    await page.getByLabel('Price', { exact: true }).fill('99.5')
    await paid.focus(); await page.keyboard.press('Space')
    const notes = page.getByRole('textbox', { name: 'Notes', exact: true })
    await notes.focus(); await page.keyboard.type('First line'); await page.keyboard.press('Enter'); await page.keyboard.type('Second line')
    await fits(page); await capture(page, 'values-form')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Booking detail', exact: true }).waitFor()
    await page.getByText('Dec 23, 2026, 1:30 PM', { exact: true }).waitFor()
    await page.getByText('12,345', { exact: true }).waitFor(); await page.getByText('99.5', { exact: true }).waitFor(); await page.getByText('Yes', { exact: true }).waitFor()
    expect(await page.locator('.wb-multiline', { hasText: 'Second line' }).innerText()).toBe('First line\nSecond line')
    await fits(page); await capture(page, 'values-detail')
    expect(await booking('Typed booking')).toMatchObject({ starts: '2026-12-23T12:30:00.000Z', seats: 12345, price: 99.5, paid: 1, notes: 'First line\nSecond line' })

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await starts.focus(); await page.keyboard.type('07012026'); await page.keyboard.press('Tab'); await page.keyboard.type('0900a')
    await paid.focus(); await page.keyboard.press('Space')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByText('Jul 1, 2026, 9:00 AM', { exact: true }).waitFor()
    expect(await booking('Typed booking')).toMatchObject({ starts: '2026-07-01T07:00:00.000Z', paid: 0 })

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    // A partly typed value is refused and nothing is written.
    await starts.focus(); await page.keyboard.press('Delete')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    // Said twice: once for the form and once under the refused field.
    await expect.poll(() => page.getByRole('alert').filter({ hasText: 'Check the form' }).count()).toBe(2)
    expect(await booking('Typed booking')).toMatchObject({ starts: '2026-07-01T07:00:00.000Z' })
    for (const name of ['Starts', 'Paid']) { await page.getByRole('button', { name: 'Clear value: ' + name, exact: true }).focus(); await page.keyboard.press('Enter') }
    expect(await starts.inputValue()).toBe('')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Booking detail', exact: true }).waitFor()
    await expect.poll(() => booking('Typed booking')).toMatchObject({ starts: null, paid: null, seats: 12345 })
  } catch (error) { console.error('Values browser body:', await page.locator('body').innerText()); throw error }
  finally { await close() }
}, 60000)

test('a precise datetime survives other edits, and the list reads in Czech', async () => {
  const { page, close } = await zoned()
  try {
    await page.goto('/bookings/booking-precise/edit')
    const starts = page.getByLabel('Starts', { exact: true })
    await expect.poll(() => starts.inputValue()).toMatch(/^2026-07-01T12:00:30\.50{0,2}$/)
    const writes: string[] = []
    page.on('request', request => { if (request.method() === 'PATCH') writes.push(request.postData()!) })
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Booking detail', exact: true }).waitFor()
    expect(writes).toEqual([])
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByLabel('Seats', { exact: true }).fill('7')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Booking detail', exact: true }).waitFor()
    expect(writes.map(body => JSON.parse(body))).toEqual([{ seats: 7 }])
    expect(await booking('Precise booking')).toMatchObject({ starts: '2026-07-01T10:00:30.500Z', notes: 'First line\nSecond line' })

    await page.goto('/bookings?lang=cs')
    await page.getByText('1. 7. 2026 12:00', { exact: true }).waitFor(); await page.getByText('Ano', { exact: true }).waitFor()
    await page.getByText(/^1\s234,5$/).waitFor()
    await fits(page); await capture(page, 'values-list-cs')
  } catch (error) { console.error('Values browser body:', await page.locator('body').innerText()); throw error }
  finally { await close() }
}, 60000)

/** Empties each segment of a filled en-US input: month, day, year, hour, minute and day period. */
async function emptyByKeyboard(page: Page, input: ReturnType<Page['getByLabel']>) {
  await input.focus()
  for (let segment = 0; segment < 6; segment++) { await page.keyboard.press('Delete'); await page.keyboard.press('ArrowRight') }
  expect(await input.evaluate(node => { const { value, validity } = node as unknown as { value: string; validity: { badInput: boolean } }; return [value, validity.badInput] })).toEqual(['', false])
}

test('390px keyboard only: emptying a datetime segment by segment clears it, and a required one blocks the save', async () => {
  const { page, close } = await zoned()
  try {
    await page.goto('/bookings/booking-plain/edit')
    const starts = page.getByLabel('Starts', { exact: true })
    await expect.poll(() => starts.inputValue()).toBe('2026-03-01T09:00')
    await emptyByKeyboard(page, starts)
    await page.getByRole('button', { name: 'Save', exact: true }).focus(); await page.keyboard.press('Enter')
    await page.getByRole('heading', { name: 'Booking detail', exact: true }).waitFor()
    await expect.poll(() => booking('Plain booking')).toMatchObject({ starts: null })

    await page.goto('/deadlines/deadline-a/edit')
    const due = page.getByLabel('Due', { exact: true })
    await expect.poll(() => due.inputValue()).toBe('2026-07-01T12:00')
    await emptyByKeyboard(page, due)
    await page.getByRole('button', { name: 'Save', exact: true }).focus(); await page.keyboard.press('Enter')
    await page.getByRole('alert').filter({ hasText: 'Required' }).first().waitFor()
    expect(await (await context.request.get('/__test/deadline', { headers: control })).json()).toEqual({ due: '2026-07-01T10:00:00.000Z' })
    await fits(page)
  } catch (error) { console.error('Values browser body:', await page.locator('body').innerText()); throw error }
  finally { await close() }
}, 60000)

test('a company lists its contacts with one query per page and loads more by keyboard', async () => {
  const page = await open(), queries: { entity: string; where?: unknown }[] = []
  page.on('request', request => { if (new URL(request.url()).pathname === '/query') queries.push(request.postDataJSON()) })
  try {
    await page.goto('/companies/company-b')
    const card = page.getByRole('region', { name: 'Company contacts', exact: true })
    await card.getByRole('button', { name: 'Member 25', exact: true }).waitFor(); await page.waitForLoadState('networkidle')
    expect(await card.locator('.wb-list-item').count()).toBe(25)
    expect(await card.getByText('Role 01', { exact: true }).count()).toBe(1)
    expect(await card.getByText('member01@example.test', { exact: true }).count()).toBe(1)
    await page.getByRole('region', { name: 'Former contacts', exact: true }).getByText('No records', { exact: true }).waitFor()
    // One query for each of the two cards, whatever the number of rows.
    expect(queries.map(query => query.entity)).toEqual(['contact', 'contact'])
    await fits(page); await capture(page, 'related')

    await card.getByRole('button', { name: 'Load more', exact: true }).focus(); await page.keyboard.press('Enter')
    await card.getByRole('button', { name: 'Member 27', exact: true }).waitFor(); await page.waitForLoadState('networkidle')
    expect(await card.locator('.wb-list-item').count()).toBe(27)
    expect(queries).toHaveLength(3)
    expect(await card.getByRole('button', { name: 'Load more', exact: true }).count()).toBe(0)

    await card.getByRole('button', { name: 'Member 01', exact: true }).focus(); await page.keyboard.press('Enter')
    await page.getByRole('heading', { name: 'Contact detail', exact: true }).waitFor()
    expect(page.url()).toContain('/contacts/member-1')
  } catch (error) { console.error('Relation browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test('the create form opened from a card has the reference filled in and changeable', async () => {
  const page = await open()
  try {
    const create = async (name: string) => {
      await page.goto('/companies/company-b')
      await page.getByRole('region', { name: 'Company contacts', exact: true }).getByRole('button', { name: 'Create', exact: true }).focus()
      await page.keyboard.press('Enter')
      await page.getByLabel('Name', { exact: true }).fill(name)
    }
    const picker = page.getByRole('combobox', { name: 'Company', exact: true })
    await create('Carded contact')
    await expect.poll(() => picker.inputValue()).toBe('Beta Example')
    expect(new URL(page.url()).search).toBe('')
    await fits(page); await capture(page, 'related-create')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Contact detail', exact: true }).waitFor()
    expect(await stored('Carded contact')).toMatchObject({ company: 'company-b' })

    await create('Moved contact')
    await expect.poll(() => picker.inputValue()).toBe('Beta Example')
    await picker.focus(); await page.getByRole('option', { name: 'Alpha Example', exact: true }).waitFor()
    await picker.press('ArrowDown'); await picker.press('Enter')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('heading', { name: 'Contact detail', exact: true }).waitFor()
    expect(await stored('Moved contact')).toMatchObject({ company: 'company-a' })
  } catch (error) { console.error('Relation browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test('the card reads in Czech at 390 px', async () => {
  const page = await open()
  try {
    await page.goto('/companies/company-b?lang=cs')
    const card = page.getByRole('region', { name: 'Kontakty firmy', exact: true })
    await card.getByRole('button', { name: 'Načíst další', exact: true }).waitFor()
    await card.getByRole('button', { name: 'Vytvořit', exact: true }).waitFor()
    expect(await card.getByText('Pozice', { exact: true }).count()).toBe(25)
    await page.getByRole('region', { name: 'Bývalé kontakty', exact: true }).getByText('Žádné záznamy', { exact: true }).waitFor()
    await fits(page); await capture(page, 'related-czech')
  } catch (error) { console.error('Relation browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test('a role without read permission on contacts sees the company and no card', async () => {
  const session = await signIn('guest@example.test'), page = await session.newPage(), queries: string[] = []
  page.setDefaultTimeout(10000)
  page.on('request', request => { if (new URL(request.url()).pathname === '/query') queries.push(request.postData() ?? '') })
  try {
    await page.goto('/companies/company-b')
    await page.getByText('Beta Example', { exact: true }).waitFor(); await page.waitForLoadState('networkidle')
    expect(await page.getByRole('region').count()).toBe(0)
    expect(await visibleText(page)).not.toMatch(/Company contacts|Former contacts|Member/)
    expect(queries).toEqual([])
    // APIRequestContext does not send Secure cookies over HTTP loopback, so the guest's session goes explicitly.
    const cookie = (await session.cookies()).map(entry => entry.name + '=' + entry.value).join('; ')
    const refused = await session.request.post('/query', { headers: { Cookie: cookie, Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'X-Organization-Id': 'org-a' }, data: { entity: 'contact', select: ['id'], where: { company: { eq: 'company-b' } }, limit: 25 } })
    expect(refused.status()).toBe(403)
  } catch (error) { console.error('Relation browser body:', await page.locator('body').innerText()); throw error }
  finally { await session.close() }
}, 60000)

/* The list against the List v2 pattern: the values the prebuilt console renders. */
const style = (page: Page, selector: string, properties: string[]) => page.evaluate(([selector, properties]) => {
  const computed = getComputedStyle(document.querySelector(selector as string)!)
  return Object.fromEntries((properties as string[]).map(name => [name, computed[name]]))
}, [selector, properties] as const)
/** The left edge and width of every cell, one list for each table row. */
const geometry = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll('.wb-table tr'), row => Array.from(row.children, cell => { const box = cell.getBoundingClientRect(); return [Math.round(box.x), Math.round(box.width)] })))
const height = (page: Page, selector: string) => page.evaluate(selector => document.querySelector(selector)!.getBoundingClientRect().height, selector)
const query = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams)
const sortState = (page: Page, name: string) => page.getByRole('columnheader', { name, exact: true }).getAttribute('aria-sort')

test.each([
  { language: 'en', title: 'Title', seats: 'Seats', search: 'Search', perPage: 'Rows per page', sortBy: 'Sort', direction: 'Direction' },
  { language: 'cs', title: 'Název', seats: 'Místa', search: 'Hledat', perPage: 'Řádků na stránku', sortBy: 'Řazení', direction: 'Směr' },
])('the list is a table with aligned columns on wide screens and stacked rows on narrow ones ($language)', async words => {
  const page = await open()
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/bookings?lang=' + words.language)
    await page.getByRole('button', { name: 'Plain booking', exact: true }).waitFor()
    const rows = await geometry(page)
    expect(rows.length).toBeGreaterThan(3)
    for (const row of rows) expect(row).toEqual(rows[0])
    expect(await page.getByText(words.seats, { exact: true }).count()).toBe(1)
    expect(await page.getByRole('columnheader').count()).toBe(5)
    expect(await style(page, '.wb-table th[data-align="right"]', ['textAlign'])).toEqual({ textAlign: 'right' })
    for (const width of [1440, 900]) {
      await page.setViewportSize({ width, height: 900 })
      const wide = width === 1440
      expect(await style(page, '.wb-list-page', ['borderTopLeftRadius'])).toEqual({ borderTopLeftRadius: '14px' })
      // At 900 px the card is narrower than 750 px, where the prebuilt toolbar tightens and its search fills the row.
      expect(await style(page, '.wb-list-toolbar', ['paddingTop', 'paddingLeft', 'minHeight'])).toEqual({ paddingTop: wide ? '16px' : '14px', paddingLeft: wide ? '22px' : '14px', minHeight: '72px' })
      if (wide) expect(await style(page, '.wb-list-search', ['width'])).toEqual({ width: '332px' })
      else expect(await page.evaluate(() => Math.round(document.querySelector('.wb-list-toolbar')!.clientWidth - document.querySelector('.wb-list-search')!.getBoundingClientRect().width))).toBe(28)
      if (!wide) await page.locator('.wb-overflow-hint').waitFor()
      if (!wide) expect(await style(page, '.wb-overflow-hint', ['backgroundColor', 'color', 'fontWeight'])).toEqual({ backgroundColor: 'rgb(244, 247, 253)', color: 'rgb(82, 100, 130)', fontWeight: '500' })
      expect(await style(page, '.wb-table thead th', ['fontSize', 'paddingLeft', 'backgroundColor'])).toEqual({ fontSize: '12px', paddingLeft: wide ? '9px' : '11px', backgroundColor: 'rgb(246, 247, 253)' })
      expect(Math.abs(await height(page, '.wb-table thead th') - 45)).toBeLessThanOrEqual(1)
      expect(Math.abs(await height(page, '.wb-table tbody td') - 66)).toBeLessThanOrEqual(1)
      expect(await style(page, '.wb-list-footer', ['fontSize', 'paddingTop'])).toEqual({ fontSize: '11px', paddingTop: wide ? '15px' : '14px' })
      await fits(page); await capture(page, 'table-' + words.language)
      await page.setViewportSize({ width, height: 900 })
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('list').waitFor()
    expect(await page.getByRole('table').count()).toBe(0)
    expect(await page.getByRole('combobox', { name: words.sortBy, exact: true }).locator('option').allInnerTexts()).toEqual(expect.arrayContaining([words.title, words.seats]))
    await page.getByRole('combobox', { name: words.sortBy, exact: true }).selectOption('seats')
    await page.getByRole('combobox', { name: words.direction, exact: true }).selectOption('desc')
    await expect.poll(() => query(page)).toMatchObject({ sort: 'seats', dir: 'desc' })
    await expect.poll(() => page.locator('.wb-list-item').first().innerText()).toContain('12')
    await page.getByRole('searchbox', { name: words.search, exact: true }).waitFor()
    await page.getByRole('combobox', { name: words.perPage, exact: true }).waitFor()
    await fits(page)
  } catch (error) { console.error('List browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test.each([
  { language: 'en', seats: 'Seats', sort: 'Sort Seats' },
  { language: 'cs', seats: 'Místa', sort: 'Seřadit Místa' },
])('a column header sorts by keyboard and announces the direction ($language)', async words => {
  const page = await open()
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/bookings?lang=' + words.language)
    const button = page.getByRole('button', { name: words.sort, exact: true })
    await button.focus(); await page.keyboard.press('Enter')
    await expect.poll(() => sortState(page, words.seats)).toBe('ascending')
    await page.keyboard.press('Enter')
    await expect.poll(() => sortState(page, words.seats)).toBe('descending')
    await expect.poll(() => query(page)).toMatchObject({ sort: 'seats', dir: 'desc' })
    await page.keyboard.press('Space')
    await expect.poll(() => sortState(page, words.seats)).toBeNull()
    expect(query(page)).not.toHaveProperty('sort')
  } catch (error) { console.error('List browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test.each([
  { language: 'en', pages: 'Rows per page' },
  { language: 'cs', pages: 'Řádků na stránku' },
])('the page numbers follow the prebuilt footer at each width ($language)', async words => {
  const page = await open()
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/contacts?lang=' + words.language + '&size=10')
    await page.getByRole('combobox', { name: words.pages, exact: true }).waitFor()
    const numbers = () => page.locator('.wb-page-number button:visible').allInnerTexts()
    // From the first page: two steps away down to 768 px, one step below it, only the current page in a narrow card.
    for (const [width, two, one] of [[1440, true, true], [900, true, true], [700, false, true], [390, false, false]] as const) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(async () => [(await numbers()).includes('3'), (await numbers()).includes('2')], { message: width + ' px' }).toEqual([two, one])
      expect(await numbers()).toContain('1')
      await fits(page)
    }
  } catch (error) { console.error('List browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)

test.each([
  { language: 'en', search: 'Search', caption: 'Company', company: 'Sort Company', back: 'Back', next: 'Next page', first: '1–25 of 27', second: '26–27 of 27' },
  { language: 'cs', search: 'Hledat', caption: 'Firma', company: 'Seřadit Firma', back: 'Zpět', next: 'Další stránka', first: '1–25 z 27', second: '26–27 z 27' },
])('reload, a copied URL and Back restore search, sort and page, one query for each page ($language)', async words => {
  const page = await open(), calls: string[] = []
  page.on('request', request => { const path = new URL(request.url()).pathname; if (/^\/(api|query)(\/|$)/.test(path)) calls.push(path) })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/contacts?lang=' + words.language)
    await page.getByRole('searchbox', { name: words.search, exact: true }).fill('Member')
    await page.getByText(words.first, { exact: true }).waitFor()
    await page.getByRole('button', { name: words.company, exact: true }).click()
    await expect.poll(() => sortState(page, words.caption)).toBe('ascending')
    await page.getByRole('button', { name: words.company, exact: true }).click()
    await expect.poll(() => sortState(page, words.caption)).toBe('descending')
    await page.waitForLoadState('networkidle'); calls.length = 0
    await page.getByRole('button', { name: words.next, exact: true }).click()
    await page.getByText(words.second, { exact: true }).waitFor(); await page.waitForLoadState('networkidle')
    expect(calls).toEqual(['/query'])
    const list = query(page), url = page.url()
    expect(list).toMatchObject({ search: 'Member', sort: 'company', dir: 'desc', page: '2' })
    const restored = async (target: Page) => {
      await target.getByText(words.second, { exact: true }).waitFor()
      expect(query(target)).toEqual(list)
      expect(await target.getByRole('searchbox', { name: words.search, exact: true }).inputValue()).toBe('Member')
      expect(await sortState(target, words.caption)).toBe('descending')
      expect(await target.locator('.wb-table tbody tr').count()).toBe(2)
    }
    calls.length = 0
    await page.reload(); await restored(page); await page.waitForLoadState('networkidle')
    expect(calls).toEqual(['/query'])
    const copy = await open()
    try { await copy.setViewportSize({ width: 1440, height: 900 }); await copy.goto(url); await restored(copy) } finally { await copy.close() }
    const detail = () => page.locator('.wb-table tbody tr').first().getByRole('button').click()
    await detail(); await page.locator('.wb-detail').waitFor()
    await page.getByRole('button', { name: words.back, exact: true }).click(); await restored(page)
    await detail(); await page.locator('.wb-detail').waitFor()
    await page.goBack(); await restored(page)

    await page.goto('/contacts?lang=' + words.language + '&sort=missing&dir=sideways&page=none&size=7')
    await page.getByRole('button', { name: 'Contact 01', exact: true }).waitFor()
    expect(await page.locator('.wb-table tbody tr').count()).toBe(25)
    expect(await page.getByRole('alert').count()).toBe(0)
  } catch (error) { console.error('List browser body:', await page.locator('body').innerText()); throw error }
  finally { await page.close() }
}, 60000)
