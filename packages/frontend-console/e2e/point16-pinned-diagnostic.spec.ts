import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import setup from './runtime/setup'
import { gotoSDK } from './list-v2-readiness'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }
const out = process.env.POINT16_OUTPUT!
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { mkdirSync(out, { recursive: true }); stop = await setup({ worker: 'list-import-worker.ts', seed: 'list-import-seed.ts' }) })
test.afterAll(async () => { await stop?.() })
for (const language of ['cs', 'en'] as const) test(`Diagnostic ${language} 390: pinned Actions operate by mouse and keyboard`, async ({ page }) => {
  const t = language === 'cs' ? cs : en
  await page.setViewportSize({ width: 390, height: 900 })
  await page.addInitScript(lang => localStorage.setItem('console-language', lang), language)
  const writes: string[] = []
  page.on('request', request => { if (['POST', 'PATCH', 'DELETE'].includes(request.method()) && /\/api\/|\/commands\//.test(request.url())) writes.push(request.url()) })
  await gotoSDK(page, '/o/org-a/e/worker')
  const readback = async () => ({
    storage: await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } })),
    database: await (await page.request.get('/__c2a/readback')).json(),
  })
  const before = await readback()
  const metrics = () => table.evaluate(node => {
    const rect = (element: Element) => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
    const style = (element: Element) => { const s = getComputedStyle(element); return { position: s.position, left: s.left, right: s.right, paddingLeft: s.paddingLeft, paddingRight: s.paddingRight, borderLeft: s.borderLeftWidth, borderRight: s.borderRightWidth, overflowX: s.overflowX, overflowY: s.overflowY } }
    const cell = node.querySelector('td.sticky')!, trigger = cell.querySelector('[data-row-actions] > button')!
    return { scrollLeft: node.scrollLeft, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, offsetWidth: (node as HTMLElement).offsetWidth, clientHeight: node.clientHeight, offsetHeight: (node as HTMLElement).offsetHeight, scrollHeight: node.scrollHeight, verticalOverflow: node.scrollHeight > node.clientHeight, verticalScrollbarWidth: (node as HTMLElement).offsetWidth - node.clientWidth - parseFloat(getComputedStyle(node).borderLeftWidth) - parseFloat(getComputedStyle(node).borderRightWidth), container: rect(node), containerStyle: style(node), edge: node.getAttribute('data-overflow-edge'), cell: rect(cell), cellStyle: style(cell), trigger: rect(trigger), devicePixelRatio, columns: Array.from(node.querySelectorAll('th')).map(th => ({ text: th.textContent, rect: rect(th) })) }
  })
  const trigger = page.locator('[data-row-actions] > button').first()
  await expect(trigger).toBeEnabled()
  const row = trigger.locator('xpath=ancestor::tr')
  const recordName = (await row.locator('a').first().innerText()).trim()
  const menu = page.getByRole('menu')
  const table = page.locator('[data-slot="table-container"][role="region"]')
  const hint = page.locator('[data-list-overflow]')
  await expect(hint).toContainText(t.listScrollHint)
  await expect(table).toHaveAccessibleName(t.listScrollRegion)
  await expect(table).toHaveAccessibleDescription(new RegExp(t.listScrollHint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const accessibility = await table.ariaSnapshot()
  const hintDescription = await table.getAttribute('aria-describedby')
  expect(hintDescription).toBe(await hint.getAttribute('id'))
  await trigger.click()
  await expect(menu.getByRole('menuitem', { name: t.edit, exact: true })).toBeVisible()
  await page.screenshot({ path: `${out}/D4-${language}-mouse-menu.png` })
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await page.locator('h1').focus()
  const tabs: string[] = []
  for (let index = 0; index < 100; index++) {
    await page.keyboard.press('Tab')
    tabs.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? ''))
    if (await trigger.evaluate(node => node === document.activeElement)) break
  }
  await expect(trigger, 'Tab reaches the row Actions control').toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toBeVisible()
  await page.screenshot({ path: `${out}/D4-${language}-keyboard-menu.png` })
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  const initial = await trigger.boundingBox()
  const initialMetrics = await metrics()
  const scroll = await table.evaluate(node => ({ width: node.clientWidth, total: node.scrollWidth, left: node.scrollLeft }))
  expect(scroll.total).toBeGreaterThan(scroll.width)
  const revealed = new Set<string>(), positions: unknown[] = [], samples: unknown[] = []
  for (let left = 0; left < scroll.total + scroll.width; left += Math.max(1, scroll.width - 100)) {
    await table.evaluate((node, left) => { node.scrollLeft = left }, left)
    const visible = await table.evaluate(node => {
      const clip = node.getBoundingClientRect()
      const pinned = node.querySelector('td.sticky')!.getBoundingClientRect()
      return Array.from(node.querySelectorAll('th')).filter(th => { const r = th.getBoundingClientRect(); return r.right > clip.left && r.left < pinned.left }).map(th => th.textContent!.trim())
    })
    visible.forEach(name => revealed.add(name))
    const bounds = await trigger.boundingBox()
    const sample = await metrics()
    expect(sample.cellStyle.position, 'diagnostic: actual sticky cell').toBe('sticky')
    expect(sample.trigger.width, 'diagnostic: visible trigger width').toBe(36)
    samples.push({ requested: left, boundingBox: bounds, ...sample })
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
    positions.push({ left: await table.evaluate(node => node.scrollLeft), visible, action: bounds })
  }
  const boundaries: unknown[] = []
  for (const boundary of ['max-1', 'max'] as const) {
    await table.evaluate((node, boundary) => { node.scrollLeft = node.scrollWidth - node.clientWidth - (boundary === 'max-1' ? 1 : 0) }, boundary)
    const immediate = await metrics()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    // Border changes can change max itself; explicitly reach the current boundary.
    await table.evaluate((node, boundary) => { node.scrollLeft = node.scrollWidth - node.clientWidth - (boundary === 'max-1' ? 1 : 0) }, boundary)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const settled = await metrics()
    expect(settled.scrollLeft, `diagnostic: exact ${boundary}`).toBe(settled.scrollWidth - settled.clientWidth - (boundary === 'max-1' ? 1 : 0))
    boundaries.push({ boundary, immediate, settled })
  }
  for (const sample of samples as { trigger: { left: number }; clientWidth: number; cell: { right: number } }[]) {
    expect(sample.trigger.left, 'diagnostic: pinned x at every D4 sample').toBe(initialMetrics.trigger.left)
    expect(sample.cell.right, 'diagnostic: sticky right edge at every D4 sample').toBe(initialMetrics.cell.right)
    expect(sample.clientWidth, 'diagnostic: stable scroll viewport at every D4 sample').toBe(initialMetrics.clientWidth)
  }
  for (const boundary of boundaries as { settled: { trigger: { left: number }; cell: { right: number }; clientWidth: number } }[]) {
    expect(boundary.settled.trigger.left, 'diagnostic: pinned x at settled max-1/max').toBe(initialMetrics.trigger.left)
    expect(boundary.settled.cell.right, 'diagnostic: sticky right edge at settled max-1/max').toBe(initialMetrics.cell.right)
    expect(boundary.settled.clientWidth, 'diagnostic: stable viewport at settled max-1/max').toBe(initialMetrics.clientWidth)
  }
  const required = await table.locator('th').allTextContents()
  for (const name of required.map(name => name.trim()).filter(name => name && name !== t.actions)) expect([...revealed], `column revealed: ${name}`).toContain(name)
  await trigger.click()
  await expect(menu).toBeVisible()
  await page.screenshot({ path: `${out}/D4-${language}-scrolled-menu.png` })
  await menu.getByRole('menuitem', { name: t.edit, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox').first()).toHaveValue(recordName)
  await page.screenshot({ path: `${out}/D4-${language}-edit-effect.png` })
  await dialog.getByRole('button', { name: t.cancel, exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  expect(writes, 'opening Edit and cancelling performs no writes').toEqual([])
  const after = await readback()
  expect(after.storage, 'diagnostic: storage unchanged by mouse/keyboard/Edit Cancel').toEqual(before.storage)
  expect(after.database, 'diagnostic: database unchanged by mouse/keyboard/Edit Cancel').toEqual(before.database)
  writeFileSync(`${out}/diagnostic-${language}.json`, JSON.stringify({ language, initialMetrics, initial, samples, boundaries, before, after, writes }, null, 2))
})
