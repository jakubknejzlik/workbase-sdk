import { test, expect, type Browser, type Locator, type Page, type TestInfo } from '@playwright/test'
import { join } from 'node:path'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

// #443: shared presentation parity with the canonical reference.
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { stop = await setup({ worker: 'shared-parity-worker.ts', seed: 'list-v2-seed.ts' }) })
test.afterAll(async () => { await stop?.() })

const paths = {
  list: '/o/org-a/e/worker', members: '/o/org-a/settings/workspace-members', detail: '/o/org-a/e/worker/w001',
  dashboard: '/o/org-a/summary', settings: '/o/org-a/settings/profile',
} as const
type Kind = keyof typeof paths
const widths = [1440, 1280, 900, 390] as const
type Width = typeof widths[number]

const badge = { paddingTop: '5px', paddingRight: '9px', paddingBottom: '5px', paddingLeft: '9px', borderRadius: '7px', fontSize: '10px', dotWidth: '6px', dotHeight: '6px' }
const toneColors = {
  positive: { backgroundColor: 'rgb(228, 248, 238)', color: 'rgb(8, 119, 82)' },
  neutral: { backgroundColor: 'rgb(237, 240, 246)', color: 'rgb(95, 102, 128)' },
  negative: { backgroundColor: 'rgb(255, 234, 241)', color: 'rgb(172, 36, 80)' },
} as const
const countShape = { fontSize: '10px', paddingTop: '3px', paddingRight: '7px', paddingBottom: '3px', paddingLeft: '7px', borderRadius: '7px', borderTopWidth: '1px', borderTopStyle: 'solid' }
const countColors = {
  inactive: { borderTopColor: 'rgb(232, 234, 244)', backgroundColor: 'rgb(242, 244, 249)', color: 'rgb(99, 110, 139)' },
  active: { borderTopColor: 'rgb(204, 242, 227)', backgroundColor: 'rgb(226, 251, 241)', color: 'rgb(8, 116, 86)' },
}

async function withPage(browser: Browser, language: 'en' | 'cs', width: Width, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, extraHTTPHeaders: { Authorization: 'Bearer list-v2-admin-session' } })
  await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
  try { await run(await context.newPage()) } finally { await context.close() }
}
async function open(page: Page, kind: Kind) {
  await page.goto(paths[kind])
  await expect(page.locator('main h1')).toBeVisible()
  if (kind === 'list') await expect(page.locator('[data-list-range]')).toBeVisible()
  if (kind === 'list' || kind === 'members') await expect(page.locator('tbody [data-list-badge]').first()).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) })
}
const relationSelector = '[data-context-list] [data-slot="data-table"]'
async function openRelation(page: Page, width: Width) {
  await page.goto('/o/org-a/e/team/south')
  const relation = page.locator(relationSelector)
  // The relation list shows cards below the md breakpoint.
  await expect(width < 768 ? relation.locator('ul > li').first() : relation.locator('tbody td a').first()).toBeVisible()
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) })
  return relation
}
const settleAnimations = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))))
async function noPageOverflow(page: Page, label: string) {
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: page overflow`).toBeLessThanOrEqual(0)
}
async function evidence(info: TestInfo, name: string, value: unknown) {
  await info.attach(`${name}.json`, { body: JSON.stringify(value), contentType: 'application/json' })
  console.log(`[shared-parity] ${name} ${JSON.stringify(value)}`)
}
async function screenshot(page: Page, info: TestInfo, name: string) {
  const directory = process.env.LIST_V2_OUTPUT ? join(process.env.LIST_V2_OUTPUT, 'shared-parity') : info.outputDir
  await page.screenshot({ path: join(directory, `${name}.png`), fullPage: true, animations: 'disabled' })
}

/** WCAG ratio of an element's text or border against its first opaque ancestor background, in any CSS color syntax. */
function contrast(target: Locator, property: 'color' | 'borderTopColor' = 'color') {
  return target.evaluate((element, property) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (color: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data] }
    const luminance = (channels: number[]) => {
      const [r, g, b] = channels.map(value => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    let background = [255, 255, 255]
    for (let node: Element | null = element; node; node = node.parentElement) {
      const [r, g, b, alpha] = rgba(getComputedStyle(node).backgroundColor)
      if (alpha === 255) { background = [r, g, b]; break }
    }
    const [high, low] = [luminance(rgba(getComputedStyle(element)[property]).slice(0, 3)), luminance(background)].sort((x, y) => y - x)
    return (high + 0.05) / (low + 0.05)
  }, property)
}

const headerGeometry = (page: Page) => page.locator('[data-list-density] table').evaluate(table => {
  const headers = [...table.querySelectorAll('thead th')]
  const cells = [...table.querySelector('tbody tr')!.children]
  const valueLeft = (cell: Element) => {
    const marked = cell.querySelector('[data-list-badge]')
    if (marked) return marked.getBoundingClientRect().left
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue
      const range = document.createRange(); range.selectNodeContents(node)
      return range.getBoundingClientRect().left
    }
    return null
  }
  return headers.flatMap((header, index) => {
    const title = header.querySelector(':scope > div.justify-start > button:not([data-filter-trigger]) span[id]')
    if (!title) return []
    const range = document.createRange(); range.selectNodeContents(title)
    return [{ column: title.textContent!, header: range.getBoundingClientRect().left, value: valueLeft(cells[index]) }]
  })
})

// #448: every left-aligned title, sortable or plain, against the first value in its column.
const sharedHeaderGeometry = (table: Locator) => table.evaluate(table => {
  const rows = [...table.querySelectorAll('tbody tr')]
  const valueLeft = (cell: Element) => {
    const lefts = [...cell.querySelectorAll('[data-list-badge], svg')].map(node => node.getBoundingClientRect()).filter(box => box.width > 1).map(box => box.left)
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue
      const range = document.createRange(); range.selectNodeContents(node)
      const box = range.getBoundingClientRect()
      if (box.width > 1) lefts.push(box.left)
    }
    return lefts.length ? Math.min(...lefts) : null
  }
  return [...table.querySelectorAll('thead th')].flatMap((header, index) => {
    const sortable = header.querySelector(':scope > div.justify-start > button:not([data-filter-trigger]) span[id]')
    const title = sortable ?? header.querySelector(':scope > div.justify-start > span[id]')
    if (!title) return []
    const range = document.createRange(); range.selectNodeContents(title)
    const value = rows.map(row => valueLeft(row.children[index])).find(left => left !== null) ?? null
    return [{ column: title.textContent!, sortable: !!sortable, header: range.getBoundingClientRect().left, value }]
  })
})

/** #448 control: puts the header rules of this page back to base 8de88fe. Returns how many rules it undid. */
const undoHeaderRule = (page: Page) => page.evaluate(() => {
  let undone = 0
  const visit = (owner: CSSStyleSheet | CSSGroupingRule) => {
    for (let index = owner.cssRules.length - 1; index >= 0; index--) {
      const rule = owner.cssRules[index]
      if (rule instanceof CSSStyleRule && rule.selectorText.startsWith('[data-slot="data-table"] th > div.justify-start > :is(')) {
        owner.deleteRule(index)
        // The declaration the #448 rule replaced.
        owner.insertRule('[data-list-density] th > div.justify-start > button[data-slot="button"]:not([data-filter-trigger]) { justify-content: flex-start; text-align: left; }', index)
        undone++
      } else if (rule instanceof CSSGroupingRule) visit(rule)
    }
  }
  for (const sheet of document.styleSheets) visit(sheet)
  return undone
})

const headerFocusRing = (page: Page, root = '[data-list-density]') => focusRing(page, page.locator(`${root} thead th > div.justify-start > button:not([data-filter-trigger])`).first())

async function focusRing(page: Page, button: Locator) {
  await button.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'center' }))
  await button.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(button).toBeFocused()
  // The shared button animates its ring in.
  await settleAnimations(page)
  return button.evaluate(element => {
    const shadow = getComputedStyle(element).boxShadow
    const spread = Math.max(0, ...shadow.split(/,(?![^(]*\))/).map(part => Number([...part.replace(/[a-z]+\([^)]*\)/g, '').matchAll(/(-?[\d.]+)px/g)][3]?.[1] ?? 0)))
    const box = element.getBoundingClientRect()
    const clipped: string[] = []
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = getComputedStyle(parent), rect = parent.getBoundingClientRect()
      if (/auto|scroll|hidden|clip/.test(style.overflowX) && (box.left - spread < rect.left || box.right + spread > rect.right)) clipped.push(`x ${parent.tagName}`)
      if (/auto|scroll|hidden|clip/.test(style.overflowY) && (box.top - spread < rect.top || box.bottom + spread > rect.bottom)) clipped.push(`y ${parent.tagName}`)
    }
    return { spread, clipped }
  })
}

const toolbarGeometry = (page: Page) => page.locator('[data-list-slot="toolbar"]').evaluate(toolbar => {
  const actions = toolbar.querySelector('.list-v2-actions')!
  const style = getComputedStyle(toolbar), box = toolbar.getBoundingClientRect(), own = actions.getBoundingClientRect()
  // The lookup panel is display:contents on desktop, so its last child is the flex neighbour.
  let previous = actions.previousElementSibling!
  while (getComputedStyle(previous).display === 'contents') previous = previous.lastElementChild!
  const before = previous.getBoundingClientRect()
  return {
    contentLeft: box.left + parseFloat(style.paddingLeft), contentRight: box.right - parseFloat(style.paddingRight), gap: parseFloat(style.columnGap),
    left: own.left, right: own.right, top: own.top, marginLeft: getComputedStyle(actions).marginLeft,
    previous: previous.textContent!.trim(), previousRight: before.right, previousBottom: before.bottom, previousTop: before.top,
    // View and Export live in the actions group; Filters precedes it on lists.
    buttonFonts: [...actions.querySelectorAll('button'), ...(previous.tagName === 'BUTTON' ? [previous] : [])].map(button => getComputedStyle(button).fontSize),
  }
})

async function setCompact(page: Page, language: 'en' | 'cs') {
  const copy = language === 'cs' ? cs : en
  await page.getByRole('button', { name: copy.listView, exact: true }).click()
  await page.getByRole('checkbox', { name: copy.listDisplayCompact, exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-list-density="compact"]')).toBeVisible()
}

function badgeStyle(target: Locator) {
  return target.evaluate(element => {
    const style = getComputedStyle(element), dot = getComputedStyle(element, '::before')
    return {
      shape: { paddingTop: style.paddingTop, paddingRight: style.paddingRight, paddingBottom: style.paddingBottom, paddingLeft: style.paddingLeft, borderRadius: style.borderTopLeftRadius, fontSize: style.fontSize, dotWidth: dot.width, dotHeight: dot.height },
      colors: { backgroundColor: style.backgroundColor, color: style.color }, dotColor: dot.backgroundColor, dotRadius: dot.borderTopLeftRadius,
    }
  })
}
async function checkBadges(page: Page, label: string) {
  const badges = page.locator('tbody [data-list-badge]')
  const seen: Record<string, Awaited<ReturnType<typeof badgeStyle>>> = {}
  for (let index = 0; index < await badges.count(); index++) {
    const item = badges.nth(index)
    const tone = (await item.getAttribute('data-tone'))!
    if (seen[tone]) continue
    const measured = seen[tone] = await badgeStyle(item)
    expect.soft(measured.shape, `${label} ${tone} shape`).toEqual(badge)
    expect.soft(measured.dotColor, `${label} ${tone} dot uses the text color`).toBe(measured.colors.color)
    expect.soft(parseFloat(measured.dotRadius), `${label} ${tone} round dot`).toBeGreaterThanOrEqual(3)
    if (tone !== 'warning') expect.soft(measured.colors, `${label} ${tone} colors`).toEqual(toneColors[tone as keyof typeof toneColors])
    expect.soft(await contrast(item), `${label} ${tone} contrast`).toBeGreaterThanOrEqual(4.5)
  }
  return seen
}

async function sidebarItems(page: Page, width: Width, language: 'en' | 'cs') {
  if (width < 768) await page.getByRole('button', { name: (language === 'cs' ? cs : en).openNavigation, exact: true }).click()
  const items = page.locator('[data-slot="sidebar-menu"] a[data-slot="sidebar-menu-button"], [data-slot="sidebar-menu"] button[data-slot="sidebar-menu-button"]').filter({ visible: true })
  await expect(items.filter({ hasText: 'Summary' })).toBeVisible()
  await settleAnimations(page)
  return items.evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.textContent!.trim(), { fontSize: getComputedStyle(node).fontSize, height: node.getBoundingClientRect().height }])))
}

test('cs 1440: header alignment control, before and after the #448 rule', async ({ browser }, info) => {
  await withPage(browser, 'cs', 1440, async page => {
    const compare = async (name: 'members' | 'relation', table: Locator, sortable: boolean, baseOffset: number) => {
      const after = await sharedHeaderGeometry(table)
      expect(await undoHeaderRule(page), `${name}: the control found the rule to undo`).toBe(1)
      // The shared button has `transition-all`: flush styles so the padding
      // transition starts, then measure after it ends.
      await table.evaluate(table => table.getBoundingClientRect())
      await settleAnimations(page)
      const before = await sharedHeaderGeometry(table)
      await evidence(info, `header-before-cs-1440-${name}`, before)
      await evidence(info, `header-after-cs-1440-${name}`, after)
      const measured = before.filter(column => column.sortable === sortable)
      expect(measured.length, `${name}: ${sortable ? 'sortable' : 'plain'} columns in the control`).toBeGreaterThanOrEqual(1)
      for (const column of measured) {
        expect(column.value, `${name} ${column.column}: a value was measured`).not.toBeNull()
        const offset = column.header - column.value!
        expect.soft(Math.abs(offset), `before ${name} ${column.column}: the 1 px check fails`).toBeGreaterThan(1)
        expect.soft(Math.abs(offset - baseOffset), `before ${name} ${column.column}: base offset ${baseOffset} px`).toBeLessThanOrEqual(1)
      }
      expect(after.map(column => column.column), `${name}: the same columns before and after`).toEqual(before.map(column => column.column))
      for (const column of after) {
        expect(column.value, `${name} ${column.column}: a value was measured`).not.toBeNull()
        expect.soft(Math.abs(column.header - column.value!), `after ${name} ${column.column}: header x equals value x`).toBeLessThanOrEqual(1)
      }
    }

    await open(page, 'members')
    await compare('members', page.locator('[data-slot="data-table"] table'), false, 8)
    const relation = await openRelation(page, 1440)
    await compare('relation', relation.locator('table'), true, 16)
  })
})

for (const language of ['en', 'cs'] as const) for (const width of widths) {
  const copy = language === 'cs' ? cs : en

  test(`${language} ${width}: rows 1 and 2, header alignment and toolbar actions`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'list')
      for (const density of ['comfortable', 'compact'] as const) {
        if (density === 'compact') await setCompact(page, language)
        const columns = await headerGeometry(page)
        await evidence(info, `row1-${language}-${width}-${density}`, columns)
        expect(columns.length, 'left-aligned sortable columns').toBeGreaterThanOrEqual(3)
        for (const column of columns) expect.soft(Math.abs(column.header - column.value!), `${density} ${column.column}: header x equals value x`).toBeLessThanOrEqual(1)
      }
      const ring = await headerFocusRing(page)
      expect.soft(ring.spread, 'header focus ring is drawn').toBeGreaterThan(0)
      expect.soft(ring.clipped, 'header focus ring is not clipped').toEqual([])
      for (const kind of ['list', 'members'] as const) {
        await open(page, kind)
        const toolbar = await toolbarGeometry(page)
        await evidence(info, `row2-${language}-${width}-${kind}`, toolbar)
        if (width === 1440) expect.soft(Math.abs(toolbar.right - toolbar.contentRight), `${kind}: actions end at the content edge`).toBeLessThanOrEqual(1)
        else if (width >= 768) {
          expect.soft(toolbar.marginLeft, `${kind}: no auto margin`).toBe('0px')
          if (kind === 'list') expect.soft(toolbar.previous, 'actions follow Filters').toBe(copy.sortAndFilter)
          const sameLine = toolbar.top < toolbar.previousBottom
          expect.soft(Math.abs(toolbar.left - (sameLine ? toolbar.previousRight + toolbar.gap : toolbar.contentLeft)), `${kind}: actions directly follow the previous control`).toBeLessThanOrEqual(1)
        } else {
          // Unchanged from main: a full-width row below the other controls.
          expect.soft(Math.abs(toolbar.left - toolbar.contentLeft), `${kind}: mobile row starts at the edge`).toBeLessThanOrEqual(1)
          expect.soft(Math.abs(toolbar.right - toolbar.contentRight), `${kind}: mobile row ends at the edge`).toBeLessThanOrEqual(1)
          expect.soft(toolbar.top, `${kind}: mobile actions own their row`).toBeGreaterThanOrEqual(toolbar.previousBottom)
          expect.soft(toolbar.marginLeft).toBe('0px')
        }
        expect.soft([...new Set(toolbar.buttonFonts)], `${kind}: toolbar button text`).toEqual([width >= 768 ? '12px' : '11px'])
        await noPageOverflow(page, kind)
      }
    })
  })

  test(`${language} ${width}: list controls match the reference size and colour`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'list')
      const measured = await page.evaluate(() => {
        const font = (selector: string) => [...document.querySelectorAll(selector)].map(node => { const style = getComputedStyle(node); return { fontSize: style.fontSize, borderRadius: style.borderRadius } })
        const middle = (node: Element) => { const box = node.getBoundingClientRect(); return box.top + box.height / 2 }
        const boxes = [...document.querySelectorAll('thead tr, tbody tr')].slice(0, 4).map(row => {
          const input = row.querySelector('input[type="checkbox"]')!, box = input.getBoundingClientRect()
          const range = document.createRange(); range.selectNodeContents(row.children[1])
          const cell = input.closest('th, td')!, cellBox = cell.getBoundingClientRect(), padding = getComputedStyle(cell)
          // Size alone hides clipping: the box must fit the cell's content width, and no wrapper may cut it.
          const clipped = [...(function* () { for (let node = input.parentElement!; node !== cell.parentElement; node = node.parentElement!) yield node })()].filter(node => {
            const outer = node.getBoundingClientRect()
            return getComputedStyle(node).overflowX !== 'visible' && (outer.left > box.left || outer.right < box.right || outer.top > box.top || outer.bottom < box.bottom)
          }).length
          return { clipped, left: box.left - cellBox.left - parseFloat(padding.paddingLeft), right: cellBox.right - parseFloat(padding.paddingRight) - box.right, width: box.width, height: box.height, offset: middle(input) - (range.getBoundingClientRect().top + range.getBoundingClientRect().height / 2) }
        })
        const color = (node: Element) => getComputedStyle(node).color
        const sorted = document.querySelector('th[aria-sort="ascending"] button')!, unsorted = document.querySelector('th:not([aria-sort="ascending"]) button')!
        return {
          actions: font('[data-resource-actions] :is(button, a)'), inputs: font('[data-list-slot="toolbar"] input'), buttons: font('[data-list-slot="toolbar"] button'), boxes,
          header: [...new Set([...document.querySelectorAll('thead th')].map(node => getComputedStyle(node).backgroundColor))],
          sorted: color(sorted), unsorted: color(unsorted), foreground: color(document.querySelector('main h1')!),
        }
      })
      await evidence(info, `controls-${language}-${width}`, measured)
      const desktop = width >= 768
      expect(measured.actions, 'Import and Add').toEqual(Array(2).fill({ fontSize: width >= 1280 ? '12px' : '11px', borderRadius: '9px' }))
      expect(measured.inputs.length, 'search and quick filter').toBeGreaterThanOrEqual(1)
      for (const input of measured.inputs) expect.soft(input, 'toolbar input').toEqual({ fontSize: desktop ? '12px' : '16px', borderRadius: '9px' })
      expect(measured.buttons.length, 'toolbar buttons').toBeGreaterThanOrEqual(3)
      for (const button of measured.buttons) expect.soft(button.borderRadius, 'toolbar button radius').toBe('9px')
      expect(measured.boxes).toHaveLength(4)
      for (const box of measured.boxes) {
        expect.soft([box.width, box.height], 'row checkbox size').toEqual([16, 16])
        expect.soft(box.clipped, 'row checkbox is not clipped').toBe(0)
        expect.soft(Math.min(box.left, box.right), 'row checkbox fits inside the cell').toBeGreaterThanOrEqual(-.5)
        expect.soft(Math.abs(box.offset), 'row checkbox is centred on the text').toBeLessThanOrEqual(1)
      }
      expect.soft(measured.header, 'table header background').toEqual(['rgb(246, 247, 253)'])
      expect.soft(measured.sorted, 'sorted column is emphasised').toBe(measured.foreground)
      expect.soft(measured.unsorted, 'other columns stay quiet').not.toBe(measured.foreground)
      await noPageOverflow(page, 'list')
      if (width !== 1280) await screenshot(page, info, `list-controls-${language}-${width}`)
    })
  })

  test(`${language} ${width}: header text starts at the value in every shared table`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      const measure = async (name: string, table: Locator) => {
        await expect(table).toBeVisible()
        const columns = await sharedHeaderGeometry(table)
        await evidence(info, `header-${language}-${width}-${name}`, columns)
        for (const column of columns) {
          expect(column.value, `${name} ${column.column}: a value was measured`).not.toBeNull()
          expect.soft(Math.abs(column.header - column.value!), `${name} ${column.column}: header x equals value x`).toBeLessThanOrEqual(1)
        }
        return columns
      }

      await open(page, 'list')
      // Measure the loaded trigger, not the loading text that stands in for it.
      const access = page.locator('tbody tr').first().locator('[data-row-access-trigger]')
      await expect(access).toBeEnabled()
      const list = await measure('list', page.locator('[data-slot="data-table"] table'))
      expect(list.filter(column => column.sortable).length, 'sortable list columns').toBeGreaterThanOrEqual(3)
      expect(list.filter(column => !column.sortable).length, 'plain list columns').toBeGreaterThanOrEqual(1)
      expect(list.map(column => column.column), 'application access column').toContain(copy.rowAccess)
      if (width === 1440) await screenshot(page, info, `header-list-${language}-${width}`)
      const accessRing = await focusRing(page, access)
      expect.soft(accessRing.spread, 'access trigger focus ring is drawn').toBeGreaterThan(0)
      expect.soft(accessRing.clipped, 'access trigger focus ring is not clipped').toEqual([])
      const target = (await access.boundingBox())!
      expect.soft(Math.min(target.width, target.height), 'access trigger pointer target').toBeGreaterThanOrEqual(24)

      await open(page, 'members')
      const members = await measure('members', page.locator('[data-slot="data-table"] table'))
      expect(members.filter(column => !column.sortable).length, 'plain Members columns').toBeGreaterThanOrEqual(1)
      expect(members.length, 'left-aligned Members columns').toBe(4)
      if (width === 1440) await screenshot(page, info, `header-members-${language}-${width}`)

      const relation = await openRelation(page, width)
      if (width < 768) {
        await expect(relation.locator('table')).toBeHidden()
        return
      }
      await expect(relation, 'the relation table keeps its own list styling').not.toHaveAttribute('data-list-density')
      const columns = await measure('relation', relation.locator('table'))
      expect(columns.filter(column => column.sortable).length, 'sortable relation columns').toBeGreaterThanOrEqual(1)
      if (width === 1440) await screenshot(page, info, `header-relation-${language}-${width}`)
      const ring = await headerFocusRing(page, relationSelector)
      expect.soft(ring.spread, 'relation header focus ring is drawn').toBeGreaterThan(0)
      expect.soft(ring.clipped, 'relation header focus ring is not clipped').toEqual([])
      const targets = await relation.locator('thead th > div > button:not([data-filter-trigger])').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect()).map(box => ({ width: box.width, height: box.height })))
      expect(targets.length).toBeGreaterThanOrEqual(1)
      for (const target of targets) { expect.soft(target.width, 'pointer target width').toBeGreaterThanOrEqual(24); expect.soft(target.height, 'pointer target height').toBeGreaterThanOrEqual(24) }
    })
  })

  test(`${language} ${width}: rows 4 and 5, view tabs and status badges`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'list')
      const tabs = page.locator('[data-list-slot="tabs"] [role="group"] button')
      await expect(tabs).toHaveCount(5)
      for (let index = 0; index < 5; index++) await expect(tabs.nth(index).locator('.tabular-nums')).toBeVisible()
      const measuredTabs = await tabs.evaluateAll(nodes => nodes.map(node => {
        const count = getComputedStyle(node.querySelector('.tabular-nums')!)
        return { pressed: node.getAttribute('aria-pressed'), fontSize: getComputedStyle(node).fontSize,
          shape: { fontSize: count.fontSize, paddingTop: count.paddingTop, paddingRight: count.paddingRight, paddingBottom: count.paddingBottom, paddingLeft: count.paddingLeft, borderRadius: count.borderTopLeftRadius, borderTopWidth: count.borderTopWidth, borderTopStyle: count.borderTopStyle },
          colors: { borderTopColor: count.borderTopColor, backgroundColor: count.backgroundColor, color: count.color } }
      }))
      await evidence(info, `row4-${language}-${width}`, measuredTabs)
      expect(measuredTabs.filter(tab => tab.pressed === 'true')).toHaveLength(1)
      for (const [index, tab] of measuredTabs.entries()) {
        expect.soft(tab.fontSize, `tab ${index} text`).toBe(width >= 768 ? '12px' : '11px')
        expect.soft(tab.shape, `tab ${index} count shape`).toEqual(countShape)
        expect.soft(tab.colors, `tab ${index} count colors`).toEqual(countColors[tab.pressed === 'true' ? 'active' : 'inactive'])
        expect.soft(await contrast(tabs.nth(index)), `tab ${index} contrast`).toBeGreaterThanOrEqual(4.5)
        expect.soft(await contrast(tabs.nth(index).locator('.tabular-nums')), `count ${index} contrast`).toBeGreaterThanOrEqual(4.5)
      }

      // The last rows of the fixture hold the archived and pending tones.
      await page.locator('[data-slot="list-page"] footer select').selectOption('50')
      await expect(page.locator('tbody tr')).toHaveCount(47)
      const listBadges = await checkBadges(page, 'list')
      await evidence(info, `row5-${language}-${width}-list`, listBadges)
      expect(Object.keys(listBadges).sort()).toEqual(['negative', 'neutral', 'positive', 'warning'])
      await noPageOverflow(page, 'list')

      await open(page, 'members')
      const members = await checkBadges(page, 'members')
      await evidence(info, `row5-${language}-${width}-members`, members)
      expect(Object.keys(members).sort()).toEqual(['neutral', 'positive'])
      const roles = await page.locator('[data-list-density] table').evaluate((table, heading) => {
        const index = [...table.querySelectorAll('thead th')].findIndex(header => header.textContent!.trim() === heading)
        return [...table.querySelectorAll('tbody tr')].map(row => {
          const cell = row.children[index]
          return { text: cell.textContent!.trim(), badges: cell.querySelectorAll('[data-slot="badge"], [data-list-badge]').length,
            backgrounds: [...cell.querySelectorAll('*')].filter(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)').length }
        })
      }, copy.role)
      expect(roles.length).toBeGreaterThan(0)
      for (const role of roles) { expect.soft(role.text).not.toBe(''); expect.soft(role.badges, `role ${role.text} has no badge`).toBe(0); expect.soft(role.backgrounds, `role ${role.text} is plain`).toBe(0) }
      await noPageOverflow(page, 'members')
    })
  })

  test(`${language} ${width}: rows 6 and 7, one sidebar item and heading size`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      const items: Partial<Record<Kind, Awaited<ReturnType<typeof sidebarItems>>>> = {}
      const headings: Partial<Record<Kind, string>> = {}
      for (const kind of Object.keys(paths) as Kind[]) {
        await open(page, kind)
        // The heading can remount while the page settles; a detached node has no computed size.
        await expect(async () => {
          headings[kind] = await page.locator('main h1').evaluate(node => getComputedStyle(node).fontSize)
          expect(headings[kind], `${kind} H1 is attached`).not.toBe('')
        }).toPass({ timeout: 10_000 })
        await noPageOverflow(page, kind)
        if (width === 1440 || width === 390) await screenshot(page, info, `${kind}-${language}-${width}`)
        items[kind] = await sidebarItems(page, width, language)
      }
      await evidence(info, `row6-${language}-${width}`, items)
      await evidence(info, `row7-${language}-${width}`, headings)
      for (const [kind, size] of Object.entries(headings)) expect.soft(size, `${kind} H1`).toBe(width >= 768 ? '32px' : '27px')
      for (const [kind, measured] of Object.entries(items)) {
        expect.soft(measured, `${kind} sidebar items equal the list page`).toEqual(items.list)
        if (width >= 768) for (const [name, item] of Object.entries(measured)) expect.soft(item.fontSize, `${kind} ${name}`).toBe('12px')
      }
    })
  })
}

// #477: shared controls, the failed list and the page actions that differed in the final comparison.
const look = (target: Locator) => target.evaluate(element => {
  const css = getComputedStyle(element)
  return { fontSize: css.fontSize, lineHeight: parseFloat(css.lineHeight), color: css.color, backgroundColor: css.backgroundColor, borderTopWidth: css.borderTopWidth, borderTopColor: css.borderTopColor, height: element.getBoundingClientRect().height }
})
for (const language of ['en', 'cs'] as const) for (const width of [1280, 390] as const) {
  const copy = language === 'cs' ? cs : en
  const navy = { color: 'rgb(255, 255, 255)', backgroundColor: 'rgb(0, 0, 80)' }

  test(`${language} ${width}: #477 display menu, filter panel and toolbar`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'list')
      const toolbar = page.locator('[data-list-slot="toolbar"]')
      const buttons = Object.fromEntries(await Promise.all([copy.sortAndFilter, copy.listView, copy.listExport].map(async name => [name, await look(toolbar.getByRole('button', { name, exact: true }))] as const)))
      for (const [name, button] of Object.entries(buttons)) {
        expect.soft(button.fontSize, name).toBe(width === 390 ? '11px' : '12px')
        if (width === 390) expect.soft(button.lineHeight, name).toBeCloseTo(16.28, 1)
        expect.soft(button.height, name).toBeGreaterThanOrEqual(40)
      }

      await toolbar.getByRole('button', { name: copy.sortAndFilter, exact: true }).click()
      const panel = page.locator('[data-list-slot="panel"]')
      await expect(panel).toBeVisible()
      const surface = await look(panel)
      const labels = await Promise.all((await panel.locator('legend:not(.sr-only)').all()).map(look))
      expect(labels.length).toBeGreaterThan(0)
      const controls = await Promise.all((await panel.locator('select, button:not([data-slot="checkbox"], [role="option"])').all()).map(look))
      const inputs = await Promise.all((await panel.locator('input:visible').all()).map(look))
      expect.soft(surface).toMatchObject({ backgroundColor: 'rgb(248, 250, 255)' })
      expect.soft(await panel.evaluate(element => getComputedStyle(element).borderBottomColor)).toBe('rgb(225, 232, 244)')
      for (const label of labels) { expect.soft(label).toMatchObject({ fontSize: '11px', color: 'rgb(73, 84, 114)' }); expect.soft(label.lineHeight).toBeCloseTo(16.28, 1) }
      for (const control of controls) { expect.soft(control.fontSize).toBe('12px'); expect.soft(control.height).toBeGreaterThanOrEqual(40) }
      for (const input of inputs) { expect.soft(input.backgroundColor).toBe('rgb(255, 255, 255)'); expect.soft(input.fontSize).toBe(width === 390 ? '16px' : '12px'); expect.soft(input.height).toBeGreaterThanOrEqual(40) }
      await noPageOverflow(page, 'filter panel')
      await screenshot(page, info, `477-filters-${language}-${width}`)
      await panel.getByRole('button', { name: copy.cancel, exact: true }).click()

      await toolbar.locator('button.list-toolbar-filter').first().click()
      const option = page.getByRole('dialog').locator('[data-slot="checkbox"][data-state="unchecked"]').first()
      await expect(option).toBeVisible()
      const optionContrast = await contrast(option, 'borderTopColor')
      expect.soft(optionContrast, 'multi-select filter checkbox').toBeGreaterThanOrEqual(3)
      await page.keyboard.press('Escape')
      await expect(option).toHaveCount(0)

      await toolbar.getByRole('button', { name: copy.listView, exact: true }).click()
      const unchecked = page.locator('[data-list-display] [data-slot="checkbox"][data-state="unchecked"]')
      await expect(unchecked.first()).toBeVisible()
      const ratios = await Promise.all((await unchecked.all()).map(box => contrast(box, 'borderTopColor')))
      for (const ratio of ratios) expect.soft(ratio, 'display menu checkbox').toBeGreaterThanOrEqual(3)
      expect.soft((await look(page.locator('[data-list-display] [data-slot="checkbox"][data-state="checked"]').first())).backgroundColor).toBe('rgb(14, 118, 103)')
      await settleAnimations(page)
      await noPageOverflow(page, 'display menu')
      await screenshot(page, info, `477-display-${language}-${width}`)
      await evidence(info, `477-controls-${language}-${width}`, { buttons, surface, labels, controls, inputs, optionContrast, ratios })
    })
  })

  test(`${language} ${width}: #477 failed list request`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'list')
      await page.route('**/query', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal_error' } }) }))
      await page.goto(`${paths.list}?search=Worker`)
      const alert = page.locator('[data-list-error]')
      await expect(alert).toBeVisible({ timeout: 20_000 })
      await expect(alert).toHaveAttribute('role', 'alert')
      const tile = await look(alert.locator(':scope > span')), title = await look(alert.locator(':scope > p').first())
      const retry = alert.getByRole('button', { name: copy.listRetry, exact: true }), action = await look(retry)
      await evidence(info, `477-error-${language}-${width}`, { tile, title, action })
      expect.soft(tile).toMatchObject({ color: 'rgb(11, 107, 84)', backgroundColor: 'rgb(231, 255, 246)', height: 56 })
      expect.soft(title).toMatchObject({ fontSize: '18px', color: 'rgb(14, 26, 80)' })
      expect.soft(action).toMatchObject({ fontSize: '12px', height: 40 })
      expect.soft(action.backgroundColor, 'primary fill').not.toBe('rgba(0, 0, 0, 0)')
      await noPageOverflow(page, 'failed list')
      await screenshot(page, info, `477-error-${language}-${width}`)
      await page.unroute('**/query')
      await retry.click()
      await expect(page.locator('[data-list-range]')).toBeVisible()
      await expect(alert).toHaveCount(0)
      expect(new URL(page.url()).searchParams.get('search')).toBe('Worker')
    })
  })

  test(`${language} ${width}: #477 detail edit and settings actions`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'detail')
      const edit = await look(page.locator('.wb-write-actions > button').filter({ has: page.locator('svg.lucide-pencil') }))
      const more = await look(page.locator('.wb-write-actions [data-row-actions] > button'))
      await noPageOverflow(page, 'detail')
      await screenshot(page, info, `477-detail-${language}-${width}`)
      await open(page, 'members')
      const invite = await look(page.locator('[data-slot="settings-heading"] button').first())
      await noPageOverflow(page, 'members')
      await open(page, 'settings')
      const save = await look(page.locator('[data-slot="settings-actions"] > button'))
      await noPageOverflow(page, 'settings')
      await screenshot(page, info, `477-settings-${language}-${width}`)
      await evidence(info, `477-actions-${language}-${width}`, { edit, more, invite, save })
      expect.soft(edit).toMatchObject({ borderTopWidth: '1px', fontSize: '12px', height: 40 })
      expect.soft(more).toMatchObject({ borderTopWidth: '1px', backgroundColor: edit.backgroundColor, height: 40 })
      expect.soft(invite).toMatchObject({ ...navy, height: 40 })
      expect.soft(save).toMatchObject({ ...navy, height: 40 })
    })
  })
}

// #480: page header actions. List pages use 11px below 1024px; the dashboard keeps 12px at every width, as in the reference.
for (const language of ['en', 'cs'] as const) for (const width of [1280, 900, 390] as const) {
  test(`${language} ${width}: #480 page header actions`, async ({ browser }, info) => {
    await withPage(browser, language, width, async page => {
      await open(page, 'list')
      const actions = page.locator('[data-resource-actions]').getByRole('button')
      await expect(actions).toHaveCount(2)
      const measured = await Promise.all((await actions.all()).map(look))
      await evidence(info, `480-actions-${language}-${width}`, measured)
      for (const action of measured) {
        expect.soft(action).toMatchObject({ fontSize: width === 1280 ? '12px' : '11px', height: 40 })
        if (width !== 1280) expect.soft(action.lineHeight).toBeCloseTo(16.28, 1)
      }
      for (const action of await actions.all()) {
        await expect(action).toBeInViewport({ ratio: 1 })
        await action.click({ trial: true })
      }
      await noPageOverflow(page, 'list header')
      await screenshot(page, info, `480-header-${language}-${width}`)
    })
  })
}
