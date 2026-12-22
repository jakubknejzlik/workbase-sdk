import { expect, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'

export type ExpectedDisabled = { name: string; makeDirty: () => Promise<void> }

// R5 chrome proof shared by source component harness and built-console matrix.
export async function visualMetrics(page: Page, dialog: Locator, footer: Locator, file: string, expectedDisabled?: ExpectedDisabled) {
  const width = page.viewportSize()!.width
  const normal = await dialog.evaluate(node => {
    const s = getComputedStyle(node), box = node.getBoundingClientRect()
    const body = node.querySelector('[data-slot="form-dialog-body"]')!, bs = getComputedStyle(body)
    return { radius: s.borderRadius, border: s.borderWidth, width: box.width, x: box.x, shadow: s.boxShadow,
      bodyPadding: bs.padding, bodyTop: bs.paddingTop, bodyInline: bs.paddingInlineStart }
  })
  const foot = await footer.evaluate(node => {
    const s = getComputedStyle(node)
    return { padding: s.padding, gap: s.gap, marginInline: s.marginInlineStart }
  })
  writeFileSync(file, JSON.stringify({ normal, foot, states: [] }, null, 2))
  expect(normal.radius).toBe('18px'); expect(normal.border).toBe('0px')
  expect(normal.shadow).toBe('rgba(8, 19, 61, 0.16) 0px 15px 55px 0px')
  expect(normal.bodyTop).toBe(width <= 530 ? '15px' : '21px')
  expect(normal.bodyInline).toBe(width <= 530 ? '15px' : '21px')
  if (width === 390) { expect(normal.width).toBe(360); expect(normal.x).toBe(15) }
  expect(foot.padding).toBe('17px 21px'); expect(foot.gap).toBe('10px')
  expect(foot.marginInline).toBe(width <= 530 ? '-15px' : '-21px')
  const active = page.locator(':focus')
  const savedFocus = await active.elementHandle()
  const states = []
  const targets = [dialog.locator('.wb-bounded-dialog-close'), ...await footer.getByRole('button').all()]
  let consumedDisabled = false
  for (const [index, target] of targets.entries()) {
    const read = () => target.evaluate(node => {
      const s = getComputedStyle(node)
      return { label: node.textContent, cursor: s.cursor, background: s.backgroundColor, border: s.borderColor, color: s.color,
        disabled: (node as HTMLButtonElement).disabled, disabledAttribute: node.hasAttribute('disabled'), ariaDisabled: node.getAttribute('aria-disabled'),
        opacity: s.opacity, pointerEvents: s.pointerEvents, paddingLeft: s.paddingLeft, paddingRight: s.paddingRight, outline: s.outline, offset: s.outlineOffset, focusVisible: node.matches(':focus-visible') }
    })
    let base = await read()
    let state = 'enabled'
    const expectsDisabled = !!expectedDisabled && await target.and(page.getByRole('button', { name: expectedDisabled.name, exact: true })).count() === 1
    if (base.disabled && !expectsDisabled) throw new Error(`unexpected disabled control ${await target.ariaSnapshot()}`)
    if (expectsDisabled) {
      if (!base.disabled) throw new Error(`expected disabled control ${expectedDisabled!.name} was enabled`)
      await expect(target).toBeDisabled()
      expect(base.disabled).toBe(true); expect(base.disabledAttribute).toBe(true)
      expect([null, 'true']).toContain(base.ariaDisabled)
      expect(base.cursor).toBe('default'); expect(base.opacity).toBe('0.5'); expect(base.pointerEvents).toBe('none')
      if (index > 0) { expect(base.paddingLeft).toBe('14px'); expect(base.paddingRight).toBe('14px') }
      // Same real pointer destination as hover(); force only bypasses the disabled
      // target's pointer-events:none hit-test, without changing DOM or CSS state.
      await target.hover({ force: true })
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
      const hover = await read()
      expect(hover.background).toBe(base.background); expect(hover.border).toBe(base.border); expect(hover.color).toBe(base.color)
      await page.mouse.move(0, 0)
      const tabStops = []
      for (let step = 0; step < 80; step++) {
        await page.keyboard.press('Tab')
        const focused = await target.evaluate(node => node === document.activeElement)
        tabStops.push(focused); expect(focused).toBe(false)
      }
      await expect(target).not.toBeFocused()
      states.push({ state: 'disabled', base, hover, tabStops, focusable: false })
      writeFileSync(file, JSON.stringify({ normal, foot, states }, null, 2))
      await expectedDisabled!.makeDirty()
      await expect(target).toBeEnabled()
      base = await read()
      expect(base.disabled).toBe(false); expect(base.disabledAttribute).toBe(false)
      state = 'enabled-after-change'
      consumedDisabled = true
    }
    expect(base.cursor).toBe('pointer')
    if (index > 0) { expect(base.paddingLeft).toBe('14px'); expect(base.paddingRight).toBe('14px') }
    await target.hover()
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
    const hover = await read()
    const primary = await target.evaluate(node => node.classList.contains('bg-primary'))
    expect(hover.background).toBe(primary ? 'rgb(22, 22, 105)' : 'rgb(238, 244, 254)')
    if (primary) expect(hover.color).toBe('rgb(255, 255, 255)')
    else expect(hover.border).toBe('rgb(184, 200, 230)')
    await page.mouse.move(0, 0)
    await page.keyboard.press('Tab')
    for (let step = 0; step < 80 && !await target.evaluate(node => node === document.activeElement); step++) await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    const focus = await read()
    expect(focus.focusVisible).toBe(true)
    expect(focus.outline).toBe('rgb(22, 119, 231) solid 3px'); expect(focus.offset).toBe('2px')
    states.push({ state, base, hover, focus })
    writeFileSync(file, JSON.stringify({ normal, foot, states }, null, 2))
  }
  if (expectedDisabled && !consumedDisabled) throw new Error(`expected disabled control ${expectedDisabled.name} was not consumed`)
  await savedFocus?.evaluate(node => (node as HTMLElement).focus())
  await savedFocus?.dispose()
  writeFileSync(file, JSON.stringify({ normal, foot, states }, null, 2))
}
