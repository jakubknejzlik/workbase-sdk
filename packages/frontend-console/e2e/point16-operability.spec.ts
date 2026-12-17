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
for (const language of ['cs', 'en'] as const) test(`D4 ${language} 390: pinned Actions operate by mouse and keyboard`, async ({ page }) => {
  const t = language === 'cs' ? cs : en
  await page.setViewportSize({ width: 390, height: 900 })
  await page.addInitScript(lang => localStorage.setItem('console-language', lang), language)
  const writes: string[] = []
  page.on('request', request => { if (['POST', 'PATCH', 'DELETE'].includes(request.method()) && /\/api\/|\/commands\//.test(request.url())) writes.push(request.url()) })
  await gotoSDK(page, '/o/org-a/e/worker')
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
  const scroll = await table.evaluate(node => ({ width: node.clientWidth, total: node.scrollWidth, left: node.scrollLeft }))
  expect(scroll.total).toBeGreaterThan(scroll.width)
  const revealed = new Set<string>(), positions: unknown[] = []
  for (let left = 0; left < scroll.total + scroll.width; left += Math.max(1, scroll.width - 100)) {
    await table.evaluate((node, left) => { node.scrollLeft = left }, left)
    const visible = await table.evaluate(node => {
      const clip = node.getBoundingClientRect()
      const pinned = node.querySelector('td.sticky')!.getBoundingClientRect()
      return Array.from(node.querySelectorAll('th')).filter(th => { const r = th.getBoundingClientRect(); return r.right > clip.left && r.left < pinned.left }).map(th => th.textContent!.trim())
    })
    visible.forEach(name => revealed.add(name))
    const bounds = await trigger.boundingBox()
    expect(bounds!.x, 'pinned Actions x while scrolling').toBe(initial!.x)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
    positions.push({ left: await table.evaluate(node => node.scrollLeft), visible, action: bounds })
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
  writeFileSync(`${out}/D4-${language}.json`, JSON.stringify({ language, width: 390, mouse: 'PASS', keyboardTabEnterEscape: 'PASS', effect: { action: t.edit, recordName, result: 'prefilled edit dialog, cancelled', writes }, pinned: 'PASS', scroll, positions, revealed: [...revealed], required, hint: { text: t.listScrollHint, describedby: hintDescription, accessibility }, tabs }, null, 2))
})

test('D1 measured fallback recovers full labels when space returns', async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 900 })
  await page.addInitScript(() => localStorage.setItem('console-language', 'cs'))
  await gotoSDK(page, '/o/org-a/e/worker')
  const button = page.getByRole('button', { name: cs.importAction, exact: true })
  await expect(button).toHaveAttribute('data-import-compact', '')
  await expect(button.locator('span')).toBeHidden()
  await expect(button).toHaveAccessibleName(cs.importAction)
  await page.setViewportSize({ width: 390, height: 900 })
  await expect(button).not.toHaveAttribute('data-import-compact')
  await expect(button.locator('span')).toBeVisible()
})
