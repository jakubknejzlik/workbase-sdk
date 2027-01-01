declare const document: { documentElement: { scrollWidth: number } }
declare const window: { innerWidth: number }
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
  context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 } })
  const sent = await context.request.post('/auth/sign-in/magic-link', { headers: { Origin: origin }, data: { email: 'staff@example.test', callbackURL: '/me' } })
  expect(sent.status(), await sent.text()).toBe(200)
  const { link } = await (await context.request.get('/__test/mail?email=staff@example.test', { headers: control })).json()
  const signed = await context.request.get(link, { maxRedirects: 0 }); expect(signed.status(), await signed.text()).toBe(302)
}, 60000)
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
