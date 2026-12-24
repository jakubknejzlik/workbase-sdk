import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }
import { point16Fixture } from './point16-fixture'
import { gotoSDK } from './list-v2-readiness'
const out = process.env.POINT16_OUTPUT!
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { mkdirSync(out, { recursive: true }); stop = await setup({ worker: 'list-import-worker.ts', seed: 'list-import-seed.ts' }) })
test.afterAll(async () => { await stop?.() })
for (const fixture of ['existing', 'comparable'] as const) for (const language of ['en', 'cs'] as const) for (const width of [1440, 1280, 900, 768, 767, 390]) test(`${fixture} ${language}/${width}: ${width < 768 ? 'narrow D1/D2' : 'desktop row preservation'}`, async ({ browser }) => {
  const t = language === 'cs' ? cs : en
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, extraHTTPHeaders: { Authorization: 'Bearer list-v2-admin-session' } })
  await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
  try {
    const page = await context.newPage()
    await point16Fixture(page, fixture)
    const served = page.waitForResponse(response => new URL(response.url()).pathname === '/o/org-a/console-model')
    await gotoSDK(page, '/o/org-a/e/worker')
    const response = await served
    expect(response.status()).toBe(200)
    const model = await response.json()
    await expect(page.getByRole('button', { name: t.importAction, exact: true })).toBeVisible()
    await expect(page.getByText(t.loading, { exact: true })).toHaveCount(0)
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))) })
    const metrics = await page.locator('h1').evaluate(title => {
      const box = (e: Element) => e.getBoundingClientRect().toJSON()
      const header = title.parentElement!, actions = header.children[1]!, style = getComputedStyle(header)
      const range = document.createRange(); range.selectNodeContents(title)
      const buttons = Array.from(actions.querySelectorAll('button,a')).map(e => ({ name: e.getAttribute('aria-label') ?? e.textContent, text: (e as HTMLElement).innerText, box: box(e), className: e.className }))
      return { title: { text: title.textContent, box: box(title), naturalTextWidth: range.getBoundingClientRect().width },
        header: box(header), headerGap: style.gap, actions: box(actions), actionGap: getComputedStyle(actions).gap, buttons,
        toolbarButtons: Array.from(document.querySelectorAll('[data-list-slot=toolbar] button')).map(e => ({ name: e.getAttribute('aria-label') ?? e.textContent, text: (e as HTMLElement).innerText, box: box(e) })),
        toolbarControls: Array.from(document.querySelectorAll('[data-list-slot=toolbar] input, [data-list-slot=toolbar] select, [data-list-slot=toolbar] button')).map(e => ({ name: e.getAttribute('aria-label') ?? e.textContent, role: e.getAttribute('role') ?? e.tagName.toLowerCase(), box: box(e) })),
        toolbar: box(document.querySelector('[data-list-slot=toolbar]')!),
        rows: Array.from(document.querySelectorAll('.list-v2-search, .list-v2-lookup-panel, .list-v2-actions')).map(e => ({ className: e.className, box: box(e), display: getComputedStyle(e).display })),
        wrap: Math.max(title.getBoundingClientRect().top, actions.getBoundingClientRect().top) >= Math.min(title.getBoundingClientRect().bottom, actions.getBoundingClientRect().bottom),
        breakpoint: { mdPx: 768, belowMd: matchMedia('(width < 768px)').matches }, viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio } }
    })
    const variants = await page.locator('[data-list-slot="toolbar"]').evaluate((toolbar, labels) => {
      const button = (name: string) => Array.from(toolbar.querySelectorAll('button')).find(node => (node.getAttribute('aria-label') ?? node.textContent) === name)!
      const columns = button(labels.columns), saved = button(labels.views), exp = button(labels.export)
      const css = getComputedStyle(columns), gap = parseFloat(getComputedStyle(columns.parentElement!).columnGap)
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d')!
      context.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`
      const text = (value: string) => context.measureText(value).width
      const columnWidth = columns.getBoundingClientRect().width, exportWidth = exp.getBoundingClientRect().width
      const chrome = columnWidth - text(labels.columns)
      return { available: columns.parentElement!.getBoundingClientRect().width, font: context.font, gap,
        existing: saved.getBoundingClientRect().width + columnWidth + exportWidth + 2 * gap,
        combined: text(labels.combined) + chrome + exportWidth + gap,
        fullLabels: text(labels.views) + chrome + columnWidth + exportWidth + 2 * gap,
        derivation: { viewsText: text(labels.views), combinedText: text(labels.combined), columnWidth, exportWidth, labelledButtonChrome: chrome } }
    }, { columns: t.listDisplay, views: t.savedViewsMenu, export: t.listExport, combined: language === 'cs' ? 'Zobrazení' : 'View' })
    const file = `${fixture}-${language}-${width}-header-actions.png`
    await page.screenshot({ path: `${out}/${file}`, animations: 'disabled' })
    writeFileSync(`${out}/${fixture}-${language}-${width}.json`, JSON.stringify({ head: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(), tree:execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(), fixture, language, width, metrics, variants, model, file, sha256:createHash('sha256').update(readFileSync(`${out}/${file}`)).digest('hex') }, null, 2))
    const header = page.locator('h1').locator('..'), actions = header.locator(':scope > div')
    const importButton = page.getByRole('button', { name: t.importAction, exact: true })
    const createButton = actions.getByRole('button').last()
    if (width < 768) {
      expect.soft(metrics.wrap, 'D1: title owns the preceding row').toBe(true)
      expect.soft(metrics.buttons[0].text, 'D1: full Import label fits below md').toBe(t.importAction)
      expect.soft(metrics.actions.x, 'D1: Import at left edge').toBe(metrics.header.x)
      expect.soft(metrics.buttons.at(-1)!.box.right, 'D1: CTA at right edge').toBe(metrics.header.right)
      expect.soft(metrics.buttons[0].box.y, 'D1: actions share row').toBe(metrics.buttons.at(-1)!.box.y)
    } else if (process.env.POINT16_BASELINE && width !== 768) {
      const baseline = JSON.parse(readFileSync(`${process.env.POINT16_BASELINE}/${language}-${width}.json`, 'utf8')).metrics
      for (const key of ['title', 'header', 'actions'] as const) {
        expect.soft(key === 'title' ? metrics.title.box : metrics[key], `D1: unchanged desktop ${key}`).toEqual(key === 'title' ? baseline.title.box : baseline[key])
      }
      expect.soft(metrics.buttons.map(button => button.box), 'D1: unchanged desktop buttons').toEqual(baseline.buttons.map((button: any) => button.box))
    }
    const toolbar = page.locator('[data-list-slot="toolbar"]')
    const filters = toolbar.getByRole('button', { name: t.sortAndFilter, exact: true })
    const lookup = toolbar.locator('.list-v2-lookup-panel')
    const filterBox = (await filters.boundingBox())!, viewBox = (await toolbar.locator('.list-v2-actions').boundingBox())!
    const selects = lookup.locator('.list-toolbar-filter')
    expect.soft(await selects.count(), 'fixture quick-select count').toBe(fixture === 'existing' ? 2 : 1)
    if (width < 768) {
      expect.soft(await lookup.evaluate(node => getComputedStyle(node).display), 'D2: a real wrapping row below md').toBe('flex')
      expect.soft(await filters.evaluate(node => node.parentElement?.classList.contains('list-v2-lookup-panel')), 'D2: Filtry after selects in their row').toBe(true)
      expect.soft(viewBox.y, 'D2: other actions on following row below md').toBeGreaterThanOrEqual(filterBox.y + filterBox.height)
      const selectBoxes = await selects.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
      if (fixture === 'comparable' || width === 767) {
        expect.soft(selectBoxes.map(box => box.y), 'D2: selects and Filtry fit together').toEqual(selectBoxes.map(() => filterBox.y))
      } else {
        expect.soft(filterBox.y, 'D2: two selects force natural Filtry wrap at 390').toBeGreaterThanOrEqual(selectBoxes.at(-1)!.bottom)
      }
      const searchBox = (await toolbar.getByRole('searchbox').boundingBox())!
      expect.soft(selectBoxes[0].y, 'D2: quick filters follow Search').toBeGreaterThanOrEqual(searchBox.y + searchBox.height)
    } else {
      expect.soft(await lookup.evaluate(node => getComputedStyle(node).display), 'desktop preserves display:contents').toBe('contents')
      if (width >= 1280) {
        const tops = metrics.toolbarControls.filter(control => control.box.width > 0 && control.box.height > 0).map(control => control.box.top)
        expect.soft(Math.max(...tops) - Math.min(...tops), 'desktop: Search/selects/Filtry/views/columns/Export share one flex line').toBeLessThanOrEqual(1)
      }
      // 768/900 have less content space beside the sidebar and preserve the original natural wrap.
      if (process.env.POINT16_BASELINE && fixture === 'existing' && width !== 768) {
        const baseline = JSON.parse(readFileSync(`${process.env.POINT16_BASELINE}/${language}-${width}.json`, 'utf8')).metrics
        expect.soft(metrics.toolbarButtons, 'desktop: every original toolbar button rectangle preserved').toEqual(baseline.toolbarButtons)
      }
      if (process.env.POINT16_TOOLBAR_BASELINE) {
        const baseline = JSON.parse(readFileSync(`${process.env.POINT16_TOOLBAR_BASELINE}/${fixture}-${language}-${width}.json`, 'utf8')).metrics
        expect.soft(metrics.toolbarControls, 'desktop: all controls preserved against ccb9fc14, same fixture').toEqual(baseline.toolbarControls)
        expect.soft(metrics.toolbar, 'desktop: toolbar rectangle preserved against ccb9fc14').toEqual(baseline.toolbar)
      }
    }
    const focusOrder = await toolbar.locator('input,select,button').evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().width > 0).map(node => node.getAttribute('aria-label') ?? node.textContent))
    const names = [t.sortAndFilter, t.savedViews, t.listDisplay, t.listExport]
    expect.soft(names.every(name => focusOrder.indexOf(name) >= 0), 'D2: all action names reachable').toBe(true)
    expect.soft(names.map(name => focusOrder.indexOf(name)), 'D2: focus order filters, views, columns, export').toEqual([...names.map(name => focusOrder.indexOf(name))].sort((a,b) => a-b))
    for (const button of [importButton, createButton, filters, toolbar.getByRole('button', { name: t.listDisplay, exact: true }), toolbar.getByRole('button', { name: t.listExport, exact: true })]) await expect(button).toBeEnabled()
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no page overflow').toBe(true)
    const ordered = [...await selects.all(), filters, toolbar.getByRole('button', { name: t.savedViewsMenu, exact: true }), toolbar.getByRole('button', { name: t.listDisplay, exact: true }), toolbar.getByRole('button', { name: t.listExport, exact: true })]
    await ordered[0].focus()
    for (const control of ordered.slice(1)) { await page.keyboard.press('Tab'); await expect(control, 'D2: actual keyboard order').toBeFocused() }

  } finally { await context.close() }
})
