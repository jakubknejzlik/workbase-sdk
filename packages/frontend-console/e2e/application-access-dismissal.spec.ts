import { test, expect, type Locator } from '@playwright/test'
import { writeFileSync, mkdirSync } from 'node:fs'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { stop = await setup({ worker: 'application-access-worker.ts', seed: 'application-access-seed.ts' }) })
test.afterAll(async () => { await stop?.() })

// Move a real scroll ancestor by one pixel, retaining the pointer over the trigger.
async function scrollAncestor(trigger: Locator) {
  return trigger.evaluate(async node => {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent), root = parent === document.scrollingElement
      for (const axis of ['x', 'y'] as const) {
        const horizontal = axis === 'x'
        const max = horizontal ? parent.scrollWidth - parent.clientWidth : parent.scrollHeight - parent.clientHeight
        if (max < 1 || (!root && !/auto|scroll/.test(horizontal ? style.overflowX : style.overflowY))) continue
        const before = horizontal ? parent.scrollLeft : parent.scrollTop
        const after = before < max ? before + 1 : before - 1
        const scroller = parent
        const target = root ? document : scroller
        await new Promise<void>(resolve => {
          target.addEventListener('scroll', () => resolve(), { once: true })
          if (horizontal) scroller.scrollLeft = after
          else scroller.scrollTop = after
        })
        return { axis, before, after: horizontal ? parent.scrollLeft : parent.scrollTop, focused: document.activeElement === node, trigger: node.getBoundingClientRect().toJSON() }
      }
    }
    throw new Error('No naturally scrollable ancestor')
  })
}

for (const language of ['en', 'cs'] as const) for (const width of [390, 1440]) {
  test(`${language} ${width}: application access tooltip dismissal`, async ({ browser }, info) => {
    const t = language === 'cs' ? cs : en
    // Short height exposes the existing page scroll at both widths without changing the DOM.
    const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 400 }, hasTouch: width === 390, isMobile: width === 390, extraHTTPHeaders: { Authorization: 'Bearer access-admin-session' } })
    await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
    const page = await context.newPage()
    const observations: object[] = []
    try {
      await page.goto('/o/org-a/e/worker')
      await expect(page.getByRole('columnheader', { name: t.rowAccess, exact: true })).toBeVisible()
      await expect(page.getByText(t.loading, { exact: true })).toHaveCount(0)
      await expect(page.getByText(t.rowAccessRefreshing, { exact: true })).toHaveCount(0)
      const trigger = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'No account', exact: true }) }).getByRole('button', { name: new RegExp(t.rowAccessActions) })
      const tooltip = page.getByRole('tooltip')
      const keyboardOpen = async () => {
        await page.mouse.move(0, 0)
        await trigger.focus()
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
        await expect(trigger).toBeFocused()
        await expect(tooltip).toHaveText(t.rowAccess_no_account)
        await expect(trigger).toHaveJSProperty('disabled', false)
        expect(await trigger.evaluate(node => node.matches(':focus-visible'))).toBe(true)
      }
      await test.step('keyboard opens; ancestor scroll preserves keyboard tooltip; Escape closes', async () => {
        await keyboardOpen()
        const scroll = await scrollAncestor(trigger)
        observations.push({ phase: 'keyboard-scroll', ...scroll })
        expect(scroll.focused).toBe(true)
        expect(scroll.after).not.toBe(scroll.before)
        await expect(tooltip).toHaveText(t.rowAccess_no_account)
        await page.keyboard.press('Escape')
        await expect(tooltip).toHaveCount(0)
        await expect(trigger).toBeFocused()
      })
      await test.step('Tab away closes', async () => {
        await keyboardOpen()
        await page.keyboard.press('Tab')
        await expect(trigger).not.toBeFocused()
        await expect(tooltip).toHaveCount(0)
      })
      await test.step('pointer hover in and out opens and closes', async () => {
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
        await trigger.hover()
        await expect(trigger).not.toBeFocused()
        await expect(tooltip).toHaveText(t.rowAccess_no_account)
        // Single-jump mouse.move(0, 0) is a separate observed failure on both baseline
        // and patch (4 FAIL each).
        // The extra-move control passes 4/4 each.
        // @radix-ui/react-tooltip@1.2.8 dist/index.mjs:146-153 onTriggerLeave;
        // :244-255 setPointerGraceArea; :273-287 effect attaches document pointermove.
        // A real path lets that listener observe departure from the grace area.
        const hull = await trigger.evaluate(node => {
          const content = document.querySelector('[data-radix-popper-content-wrapper]')!
          const a = node.getBoundingClientRect(), b = content.getBoundingClientRect()
          return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) }
        })
        const outside = { x: 0, y: 0 }
        expect(outside.x < hull.left || outside.x > hull.right || outside.y < hull.top || outside.y > hull.bottom).toBe(true)
        await page.mouse.move(outside.x, outside.y, { steps: 20 })
        await expect(tooltip).toHaveCount(0)
      })
      await test.step('ancestor scroll closes hover tooltip with stationary pointer and no focus', async () => {
        await trigger.hover()
        await expect(tooltip).toHaveText(t.rowAccess_no_account)
        await expect(trigger).not.toBeFocused()
        const scroll = await scrollAncestor(trigger)
        observations.push({ phase: 'hover-scroll', ...scroll })
        expect(scroll.focused).toBe(false)
        expect(scroll.after).not.toBe(scroll.before)
        await expect(tooltip).toHaveCount(0)
      })
      await test.step('scroll trigger outside viewport then move focus; no orphan tooltip', async () => {
        await page.setViewportSize({ width, height: 240 })
        await keyboardOpen()
        const geometry = await trigger.evaluate(async node => {
          const root = document.scrollingElement!
          if (root.scrollTop !== 0) await new Promise<void>(resolve => {
            document.addEventListener('scroll', () => resolve(), { once: true })
            root.scrollTop = 0
          })
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          return { scrollTop: root.scrollTop, rect: node.getBoundingClientRect().toJSON(), viewportHeight: innerHeight }
        })
        observations.push({ phase: 'offscreen-focused', ...geometry })
        await expect(trigger).not.toBeInViewport()
        await page.keyboard.press('Tab')
        await expect(trigger).not.toBeFocused()
        await expect(tooltip).toHaveCount(0)
      })
    } finally {
      mkdirSync(info.outputDir, { recursive: true })
      writeFileSync(info.outputPath('dismissal-observations.json'), JSON.stringify(observations, null, 2))
      await context.close()
    }
  })
}

// Independent cases keep every mandatory menu/offscreen path executable even if
// another case fails. No fixture mutation or consumer-specific oracle is used.
for (const language of ['en', 'cs'] as const) for (const width of [390, 1440]) {
  const t = language === 'cs' ? cs : en
  const openPage = async (browser: import('@playwright/test').Browser) => {
    const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 400 }, hasTouch: width === 390, isMobile: width === 390, extraHTTPHeaders: { Authorization: 'Bearer access-admin-session' } })
    await context.addInitScript(lang => localStorage.setItem('console-language', lang), language)
    const page = await context.newPage()
    await page.goto('/o/org-a/e/worker')
    await expect(page.getByRole('columnheader', { name: t.rowAccess, exact: true })).toBeVisible()
    await expect(page.getByText(t.loading, { exact: true })).toHaveCount(0)
    await expect(page.getByText(t.rowAccessRefreshing, { exact: true })).toHaveCount(0)
    const access = (record: string) => page.getByRole('row').filter({ has: page.getByRole('link', { name: record, exact: true }) }).getByRole('button', { name: new RegExp(t.rowAccessActions) })
    return { context, page, access, tooltip: page.getByRole('tooltip') }
  }
  test(`${language} ${width}: focused trigger outside viewport has no detached visible tooltip`, async ({ browser }, info) => {
    const { context, page, access, tooltip } = await openPage(browser)
    const trigger = access('No account')
    const observations: object[] = []
    try {
      await page.setViewportSize({ width, height: 240 })
      await page.mouse.move(0, 0)
      await trigger.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(trigger).toBeFocused()
      await expect(tooltip).toHaveText(t.rowAccess_no_account)
      const geometry = await trigger.evaluate(async node => {
        const root = document.scrollingElement!
        const before = root.scrollTop
        if (before !== 0) await new Promise<void>(resolve => {
          document.addEventListener('scroll', () => resolve(), { once: true })
          root.scrollTop = 0
        })
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        return { before, after: root.scrollTop, trigger: node.getBoundingClientRect().toJSON(), viewportHeight: innerHeight, focused: document.activeElement === node }
      })
      const position = await tooltip.evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
        const wrapper = node.closest('[data-radix-popper-content-wrapper]')
        return { rect: rect.toJSON(), wrapper: wrapper?.getBoundingClientRect().toJSON(), visibility: style.visibility, display: style.display, opacity: style.opacity, text: node.textContent }
      }))
      observations.push({ phase: 'offscreen-still-focused', ...geometry, tooltip: position })
      expect(geometry.after).not.toBe(geometry.before)
      await expect(trigger).not.toBeInViewport()
      await expect(trigger).toBeFocused()
      // H: measure the real wrapper, not the CSS visibility of its 1px role span.
      const wrapper = position[0]?.wrapper
      expect(wrapper).toBeDefined()
      const intersection = Math.max(0, Math.min(wrapper!.right, width) - Math.max(wrapper!.left, 0))
        * Math.max(0, Math.min(wrapper!.bottom, geometry.viewportHeight) - Math.max(wrapper!.top, 0))
      expect(intersection).toBe(0)
      await trigger.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest' }))
      await expect(trigger).toBeFocused()
      await expect(trigger).toBeInViewport()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(tooltip).toHaveText(t.rowAccess_no_account)
      await expect(tooltip).toBeVisible()
      // Position checks measure the painted wrapper; the accessibility span is clipped to 1px.
      const returned = await trigger.boundingBox(), content = await tooltip.locator('xpath=ancestor::*[@data-radix-popper-content-wrapper]').boundingBox()
      observations.push({ phase: 'returned-focused', trigger: returned, tooltip: content })
      expect(returned).not.toBeNull()
      expect(content).not.toBeNull()
      expect(content!.x).toBeLessThan(returned!.x + returned!.width + content!.width)
      expect(content!.x + content!.width).toBeGreaterThan(returned!.x - content!.width)
      expect(Math.min(Math.abs(content!.y + content!.height - returned!.y), Math.abs(content!.y - returned!.y - returned!.height))).toBeLessThanOrEqual(10)
    } finally {
      mkdirSync(info.outputDir, { recursive: true })
      writeFileSync(info.outputPath('focused-offscreen-observations.json'), JSON.stringify(observations, null, 2))
      await context.close()
    }
  })
  for (const modality of ['keyboard', 'pointer'] as const) for (const source of ['same trigger', 'other trigger'] as const) for (const dismissal of ['Escape', 'outside click', 'item selection'] as const) {
    test(`${language} ${width}: menu ${modality}, ${source}, ${dismissal}`, async ({ browser }, info) => {
      const { context, page, access, tooltip } = await openPage(browser)
      const trigger = access('No account')
      const menuTrigger = source === 'same trigger' ? trigger : access('Pending record')
      const expectedText = source === 'same trigger' ? t.rowAccess_no_account : t.rowAccess_invited
      try {
        if (modality === 'keyboard') {
          await trigger.focus()
          await page.keyboard.press('Shift+Tab')
          await page.keyboard.press('Tab')
        } else {
          await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
          await trigger.hover()
        }
        await expect(tooltip).toHaveText(t.rowAccess_no_account)
        if (modality === 'keyboard') {
          if (source === 'other trigger') await menuTrigger.focus()
          await page.keyboard.press('Enter')
        } else await menuTrigger.click()
        const menu = page.getByRole('menu')
        await expect(menu).toBeVisible()
        await expect(tooltip).toHaveCount(0)
        if (dismissal === 'Escape') await page.keyboard.press('Escape')
        else if (dismissal === 'outside click') {
          const box = await menu.boundingBox()
          expect(box).not.toBeNull()
          expect(8 < box!.x || 8 > box!.x + box!.width || 8 < box!.y || 8 > box!.y + box!.height).toBe(true)
          await page.mouse.click(8, 8)
        }
        else {
          const item = page.getByRole('menuitem', { name: source === 'same trigger' ? t.rowFindMember : t.rowChangeMemberOrEmail, exact: true })
          if (modality === 'keyboard') { await item.focus(); await page.keyboard.press('Enter') }
          else await item.click()
          await expect(menu).toHaveCount(0)
          await expect(tooltip).toHaveCount(0)
          const dialog = page.getByRole('dialog')
          await expect(dialog).toBeVisible()
          if (modality === 'keyboard') {
            // Owner decision (Jarvis, 2026-12-16): the open combobox owns Escape #1.
            const combobox = dialog.getByRole('combobox')
            await expect(combobox).toHaveAttribute('aria-expanded', 'true')
            await expect(dialog.getByRole('listbox')).toHaveCount(1)
            await page.keyboard.press('Escape')
            await expect(dialog.getByRole('listbox')).toHaveCount(0)
            await expect(combobox).toHaveAttribute('aria-expanded', 'false')
            await expect(dialog).toBeVisible()
            expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true)
            await page.keyboard.press('Escape')
          }
          else await dialog.getByRole('button', { name: t.cancel, exact: true }).click()
          await expect(dialog).toHaveCount(0)
        }
        await expect(menu).toHaveCount(0)
        await expect(menuTrigger).toBeFocused()
        // Re-enter through the original #209 keyboard path after focus restoration.
        await page.mouse.move(0, 0, { steps: 20 })
        await page.keyboard.press('Shift+Tab')
        await page.keyboard.press('Tab')
        await expect(menuTrigger).toBeFocused()
        await expect(tooltip).toHaveText(expectedText)
        await page.keyboard.press('Escape')
        await expect(tooltip).toHaveCount(0)
      } finally {
        await context.close()
      }
    })
  }
}
