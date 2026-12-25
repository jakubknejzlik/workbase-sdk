import { test, expect, type Page, type Browser, type TestInfo } from '@playwright/test'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

// #315 follow-up: the shared horizontal-scroll hint matches the canonical reference `.table-scroll-hint`.
const reference = {
  hint: { backgroundColor: 'rgb(244, 247, 253)', color: 'rgb(82, 100, 130)', fontSize: '11px', fontWeight: '500', lineHeight: '15.95px', paddingTop: '9px', paddingBottom: '9px', paddingLeft: '14px', paddingRight: '14px', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'rgb(226, 232, 243)' },
  arrow: { fontSize: '16px', fontWeight: '700', color: 'rgb(46, 95, 159)', marginRight: '6px' },
}
const pages = [
  { name: 'list', path: '/o/org-a/e/specimens' },
  { name: 'members', path: '/o/org-a/settings/workspace-members' },
  { name: 'audit', path: '/o/org-a/settings/activity' },
  { name: 'dashboard', path: '/o/org-a/summary' },
]
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { stop = await setup() })
test.afterAll(async () => { await stop?.() })

const luminance = (rgb: string) => {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
async function regions(page: Page) {
  return page.locator('[data-slot="table-container"][role="region"]').evaluateAll(nodes => nodes.map(node => ({ overflow: node.scrollWidth > node.clientWidth + 1, describedBy: node.getAttribute('aria-describedby') })))
}

async function inspect(browser: Browser, info: TestInfo, target: (typeof pages)[number], language: 'en' | 'cs', width: number, expected?: 'overflow' | 'none') {
  const copy = language === 'cs' ? cs : en
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, extraHTTPHeaders: { Authorization: 'Bearer w29-owner-session' } })
  await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
  try {
    const page = await context.newPage()
    await page.goto(target.path)
    await expect(page.locator('[data-slot="table-container"][role="region"]').first()).toBeVisible()
    await page.evaluate(async () => { await document.fonts.ready })
    const state = await regions(page)
    const overflowing = state.filter(region => region.overflow).length
    const branch = overflowing ? 'overflow' : 'none'
    await info.attach(`branch-${target.name}-${language}-${width}.json`, { body: JSON.stringify({ branch, regions: state.length, overflowing }), contentType: 'application/json' })
    if (expected === 'overflow') expect(overflowing, `${target.name} must overflow at ${width}`).toBeGreaterThan(0)
    if (expected === 'none') expect(overflowing, `${target.name} must not overflow at ${width}`).toBe(0)
    const hints = page.locator('[data-list-overflow]')
    if (overflowing) {
      await expect(hints).toHaveCount(overflowing)
      for (const [index, region] of state.filter(region => region.overflow).entries()) {
        const hint = hints.nth(index)
        await expect(hint).toBeVisible()
        await expect(hint).toContainText(copy.listScrollHint)
        expect(region.describedBy).toBe(await hint.getAttribute('id'))
        await expect(hint.locator('> span')).toHaveAttribute('aria-hidden', 'true')
        const measured = await hint.evaluate(node => {
          const s = getComputedStyle(node), a = getComputedStyle(node.querySelector('span[aria-hidden="true"]')!)
          return { height: node.getBoundingClientRect().height, hint: { backgroundColor: s.backgroundColor, color: s.color, fontSize: s.fontSize, fontWeight: s.fontWeight, lineHeight: s.lineHeight, paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, paddingLeft: s.paddingLeft, paddingRight: s.paddingRight, borderBottomWidth: s.borderBottomWidth, borderBottomStyle: s.borderBottomStyle, borderBottomColor: s.borderBottomColor }, arrow: { fontSize: a.fontSize, fontWeight: a.fontWeight, color: a.color, marginRight: a.marginRight } }
        })
        await info.attach(`hint-${target.name}-${language}-${width}.json`, { body: JSON.stringify(measured), contentType: 'application/json' })
        expect(measured.hint).toEqual(reference.hint)
        expect(measured.arrow).toEqual(reference.arrow)
        expect(contrast(measured.hint.color, measured.hint.backgroundColor)).toBeGreaterThanOrEqual(4.5)
      }
    } else {
      await expect(hints).toHaveCount(0)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no page horizontal overflow').toBe(true)
  } finally { await context.close() }
}

for (const language of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390]) for (const target of pages) {
  test(`${target.name} ${language} ${width}: scroll hint style follows the reference`, async ({ browser }, info) => { await inspect(browser, info, target, language, width) })
}

// Mandatory, non-conditional states per page: 390 must overflow, the wide viewport must not.
for (const language of ['en', 'cs'] as const) for (const target of pages) {
  test(`${target.name} ${language}: overflow state (390) shows the styled hint`, async ({ browser }, info) => { await inspect(browser, info, target, language, 390, 'overflow') })
  test(`${target.name} ${language}: no-overflow state (2400) renders no hint`, async ({ browser }, info) => { await inspect(browser, info, target, language, 2400, 'none') })
}
