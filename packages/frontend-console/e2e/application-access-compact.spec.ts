import { test, expect, type Locator } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

const evidence = process.env.WB_COMPACT_OUTPUT
if (!evidence) throw new Error('WB_COMPACT_OUTPUT is required')
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => {
  mkdirSync(evidence, { recursive: true })
  stop = await setup({ worker: 'application-access-worker.ts', seed: 'application-access-seed.ts' })
})
test.afterAll(async () => { await stop?.() })
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
async function box(locator: Locator) {
  return locator.evaluate(element => {
    const r = element.getBoundingClientRect(), s = getComputedStyle(element)
    return { rect: r.toJSON(), padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft],
      margin: [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft], gap: s.gap,
      display: s.display, className: element.className, text: element.textContent }
  })
}
for (const language of ['en', 'cs'] as const) for (const width of [1440, 900, 390]) {
  test(`${language} ${width}: closed list/detail access pair and Staff DOM absence`, async ({ browser }) => {
    test.setTimeout(90_000)
    const t = language === 'cs' ? cs : en
    const contexts = await Promise.all(['admin', 'staff'].map(role => browser.newContext({ baseURL: origin,
      viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390,
      extraHTTPHeaders: { Authorization: `Bearer access-${role}-session` } })))
    for (const context of contexts) await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
    const [owner, staff] = contexts, page = await owner.newPage()
    const pairs: object[] = []
    const identity = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() }
    const settle = async () => {
      await expect(page.getByText(t.loading, { exact: true })).toHaveCount(0)
      await expect(page.getByText(t.rowAccessRefreshing, { exact: true })).toHaveCount(0)
      await page.evaluate(async () => { await document.fonts.ready; (document.activeElement as HTMLElement)?.blur() })
      await page.mouse.move(0, 0)
      await expect(page.getByRole('menu')).toHaveCount(0)
      await expect(page.getByRole('tooltip')).toHaveCount(0)
    }
    try {
      for (const [id, name, state] of [['one', 'No account', 'no_account'], ['two', 'Pending record', 'invited'], ['three', 'Linked record', 'signed_in']] as const) {
        const status = await owner.request.get(`/orgs/org-a/row-access/worker/${id}`, { headers: { 'X-Organization-Id': 'org-a' } })
        expect(status.status()).toBe(200)
        const before = await status.json()
        expect(before.state).toBe(state)
        await page.goto('/o/org-a/e/worker')
        const row = page.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) })
        const listTrigger = row.getByRole('button', { name: new RegExp(t.rowAccessActions) })
        await expect(listTrigger).toHaveAccessibleName(new RegExp(t[`rowAccess_${state}`]))
        await expect(listTrigger).toHaveCSS('height', '24px')
        await listTrigger.scrollIntoViewIfNeeded(); await settle()
        const listFile = `${language}-${width}-${state}-list-closed.png`
        await page.screenshot({ path: `${evidence}/${listFile}`, animations: 'disabled' })
        const list = { trigger: await box(listTrigger), row: await box(row), file: listFile,
          sha256: sha(readFileSync(`${evidence}/${listFile}`)), accessibleName: await listTrigger.getAttribute('aria-label') }
        await page.goto(`/o/org-a/e/worker/${id}`)
        await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
        const card = page.locator('[data-application-access]')
        const detailTrigger = card.getByRole('button', { name: new RegExp(t.rowAccessActions) })
        await expect(detailTrigger).toHaveAccessibleName(new RegExp(t[`rowAccess_${state}`]))
        await expect(detailTrigger).toHaveCSS('height', '24px')
        await card.scrollIntoViewIfNeeded(); await settle()
        const detailFile = `${language}-${width}-${state}-detail-closed.png`
        await page.screenshot({ path: `${evidence}/${detailFile}`, animations: 'disabled' })
        const detail = { trigger: await box(detailTrigger), wholeBlock: await box(card),
          layoutAllocation: await card.evaluate(element => {
            const wrapper = element.closest('[data-detail-card]') ?? element
            const parent = wrapper.parentElement!, s = getComputedStyle(parent)
            const rect = (e: Element | null) => e?.getBoundingClientRect().toJSON() ?? null
            return { wrapper: rect(wrapper), parent: rect(parent), parentGap: s.gap,
              parentColumns: s.gridTemplateColumns, previous: rect(wrapper.previousElementSibling), next: rect(wrapper.nextElementSibling) }
          }), file: detailFile, sha256: sha(readFileSync(`${evidence}/${detailFile}`)),
          accessibleName: await detailTrigger.getAttribute('aria-label') }
        const after = await owner.request.get(`/orgs/org-a/row-access/worker/${id}`, { headers: { 'X-Organization-Id': 'org-a' } })
        expect(after.status()).toBe(200)
        expect(await after.json()).toEqual(before)
        pairs.push({ id, name, state, language, viewport: { width, height: 900 }, status: before, list, detail, recordStateUnchanged: true })
      }
      const staffPage = await staff.newPage(), absent: object[] = []
      for (const path of ['/o/org-a/e/worker', '/o/org-a/e/worker/four']) {
        await staffPage.goto(path)
        if (path.endsWith('/four')) await expect(staffPage.getByRole('heading', { name: 'Staff record', exact: true })).toBeVisible()
        else await expect(staffPage.getByRole('link', { name: 'Staff record', exact: true })).toBeVisible()
        await expect(staffPage.getByRole('button', { name: new RegExp(t.rowAccessActions) })).toHaveCount(0)
        await expect(staffPage.locator('[data-application-access]')).toHaveCount(0)
        const file = `${language}-${width}-staff-${path.endsWith('/four') ? 'detail' : 'list'}-absent.png`
        await staffPage.screenshot({ path: `${evidence}/${file}`, animations: 'disabled' })
        absent.push({ path, controlByRoleCount: 0, applicationAccessBlocks: 0, dom: await staffPage.locator('main').ariaSnapshot(), file })
      }
      writeFileSync(`${evidence}/${language}-${width}.json`, JSON.stringify({ ...identity, language, width, pairs, staff: absent }, null, 2) + '\n')
    } finally { await Promise.allSettled(contexts.map(context => context.close())) }
  })
}
