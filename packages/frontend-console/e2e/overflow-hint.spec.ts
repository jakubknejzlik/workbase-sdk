import { test, expect, type Page, type TestInfo, type Browser } from '@playwright/test'
import setup, { origin } from './runtime/setup'
import { narrowSettingsColumns } from './runtime/overflow-hint-fixture'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

// #315 follow-up: the shared horizontal-scroll hint matches the canonical reference `.table-scroll-hint`.
const reference = {
  hint: { backgroundColor: 'rgb(244, 247, 253)', color: 'rgb(82, 100, 130)', fontSize: '11px', fontWeight: '500', lineHeight: '15.95px', paddingTop: '9px', paddingBottom: '9px', paddingLeft: '14px', paddingRight: '14px', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'rgb(226, 232, 243)' },
  arrow: { fontSize: '16px', fontWeight: '700', color: 'rgb(46, 95, 159)', marginRight: '6px', verticalAlign: '-1px' },
}
const pages = [
  { name: 'list', path: '/e/specimens' },
  { name: 'members', path: '/settings/workspace-members' },
  { name: 'audit', path: '/settings/activity' },
  { name: 'dashboard', path: '/summary' },
]
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { stop = await setup({ worker: 'overflow-hint-worker.ts', seed: 'overflow-hint-seed.ts' }) })
test.afterAll(async () => { await stop?.() })

const luminance = (rgb: string) => {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
async function regions(page: Page) {
  return page.locator('[data-slot="table-container"][role="region"]').evaluateAll(nodes => nodes.map(node => ({ scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, overflow: node.scrollWidth > node.clientWidth, describedBy: node.getAttribute('aria-describedby') })))
}

async function checkOverflow(page: Page, info: TestInfo, target: typeof pages[number], language: 'en' | 'cs', width: number, state: Awaited<ReturnType<typeof regions>>) {
  const copy = language === 'cs' ? cs : en
  const overflowing = state.filter(region => region.overflow).length
  const hints = page.locator('[data-list-overflow]')
  await expect(hints).toHaveCount(overflowing)
  for (const [index, region] of state.filter(region => region.overflow).entries()) {
    const hint = hints.nth(index)
    await expect(hint).toBeVisible()
    await expect(hint).toContainText(copy.listScrollHint)
    expect(region.describedBy).toBe(await hint.getAttribute('id'))
    await expect(hint.locator('> span')).toHaveAttribute('aria-hidden', 'true')
    const measured = await hint.evaluate(node => {
      const s = getComputedStyle(node), a = getComputedStyle(node.querySelector('span[aria-hidden="true"]')!)
      return { height: node.getBoundingClientRect().height, hint: { backgroundColor: s.backgroundColor, color: s.color, fontSize: s.fontSize, fontWeight: s.fontWeight, lineHeight: s.lineHeight, paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, paddingLeft: s.paddingLeft, paddingRight: s.paddingRight, borderBottomWidth: s.borderBottomWidth, borderBottomStyle: s.borderBottomStyle, borderBottomColor: s.borderBottomColor }, arrow: { fontSize: a.fontSize, fontWeight: a.fontWeight, color: a.color, marginRight: a.marginRight, verticalAlign: a.verticalAlign } }
    })
    await info.attach(`hint-${target.name}-${language}-${width}.json`, { body: JSON.stringify(measured), contentType: 'application/json' })
    expect(measured.hint).toEqual(reference.hint)
    expect(measured.arrow).toEqual(reference.arrow)
    expect(contrast(measured.hint.color, measured.hint.backgroundColor)).toBeGreaterThanOrEqual(4.5)
  }
}

// These are product-layout expectations, never selected from measured fixture state.
// See runtime/overflow-hint-coverage.md for the unreachable opposite states.
const settingsWide = { 1440: 'none', 1280: 'none', 900: 'overflow', 390: 'overflow' } as const

async function checkPage(browser: Browser, info: TestInfo, target: typeof pages[number], language: 'en' | 'cs', width: 1440 | 1280 | 900 | 390, variant: 'narrow' | 'wide', expected: 'overflow' | 'none') {
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, extraHTTPHeaders: { Authorization: 'Bearer w29-owner-session' } })
  await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
  try {
    const page = await context.newPage()
    await page.goto(`/o/overflow-${variant}${target.path}`)
    const rowId = target.name === 'members' ? variant === 'wide' ? 'member:hint-wide' : 'member:owner' : `hint-${variant}`
    await expect(page.locator(`[data-row-id="${rowId}"]`).first()).toBeVisible()
    if (variant === 'narrow' && (target.name === 'members' || target.name === 'audit')) await narrowSettingsColumns(page, (language === 'cs' ? cs : en).listDisplay, target.name)
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) })
    const state = await regions(page)
    const overflowing = state.filter(region => region.overflow).length
    const hints = page.locator('[data-list-overflow]')
    const coverage = { page: target.name, language, width, expected, branch: overflowing ? 'overflow' : 'none', regionCount: state.length, overflowing, hintCount: await hints.count(), variant }
    await info.attach('overflow-state.json', { body: JSON.stringify({ ...coverage, regions: state }), contentType: 'application/json' })
    console.log(JSON.stringify(coverage))
    expect(state.length, 'the page must render its table regions').toBeGreaterThan(0)
    if (expected === 'overflow') {
      expect(overflowing, 'pinned overflow state').toBeGreaterThan(0)
      await checkOverflow(page, info, target, language, width, state)
    } else {
      expect(overflowing, 'pinned no-overflow state').toBe(0)
      await expect(hints).toHaveCount(0)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no page horizontal overflow').toBe(true)
  } finally { await context.close() }
}

// Fixtures use SDK column configuration and the settings Columns UI.
// They do NOT constitute both states in every cell; unreachable states are documented.
// The previous 16 mandatory cases add no page/locale/state coverage and are removed.
for (const language of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 390] as const) for (const target of pages) for (const variant of ['narrow', 'wide'] as const) {
  const expected = variant === 'narrow' ? 'none' : target.name === 'list' || target.name === 'dashboard' ? 'overflow' : settingsWide[width]
  test(`${target.name} ${language} ${width} ${variant}: pinned ${expected}`, async ({ browser }, info) => {
    await checkPage(browser, info, target, language, width, variant, expected)
  })
}
