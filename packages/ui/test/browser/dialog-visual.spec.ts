import { test, expect } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { evidence } from './dialog-assertions'
import { visualMetrics } from './dialog-visual-assertions'

for (const width of [1440, 1280, 900, 390]) test(`source component harness: R5 overrides and shared non-regression/${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/bounded-dialog.html')
  await page.getByRole('button', { name: 'Visual default', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Visual field')).toBeFocused()
  await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' && !a.pending))
  await visualMetrics(page, dialog, dialog.locator('[data-slot="mutation-footer"]'), `${evidence}/default-${width}-r5-visual.json`)
  const defaultWidth = await dialog.evaluate(node => node.getBoundingClientRect().width)
  expect(defaultWidth).toBe(width === 390 ? 360 : 580)
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Visual host', exact: true }).click()
  await expect(dialog.getByLabel('Visual field')).toBeFocused()
  await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' && !a.pending))
  const host = await dialog.evaluate(node => ({ maxWidth: getComputedStyle(node).maxWidth,
    padding: getComputedStyle(node.querySelector('[data-slot="mutation-footer"] button:last-child')!).paddingInlineStart }))
  expect(host.maxWidth).toBe(width === 390 ? '360px' : '425px'); expect(host.padding).toBe('24px')
  writeFileSync(`${evidence}/host-${width}.json`, JSON.stringify(host, null, 2))
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0)
  for (const kind of ['confirm', 'delete']) {
    await page.getByRole('button', { name: `Visual ${kind}`, exact: true }).click()
    const shared = page.getByRole('alertdialog')
    await expect(shared).toBeVisible()
    const metrics = await shared.evaluate(node => ({ radius: getComputedStyle(node).borderRadius, border: getComputedStyle(node).borderWidth, bounded: node.classList.contains('wb-bounded-dialog') }))
    expect(metrics).toEqual({ radius: '14px', border: '1px', bounded: false })
    writeFileSync(`${evidence}/${kind}-${width}.json`, JSON.stringify(metrics, null, 2))
    await shared.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(shared).toHaveCount(0)
  }
})

test('canonical reference: full five-style cascade computed R5 values', async ({ page }) => {
  const path = process.env.WB_DIALOG_REFERENCE_HTML
  if (!path) throw new Error('WB_DIALOG_REFERENCE_HTML must point to the private reference HTML (reference-only gate; no skip)')
  const html = readFileSync(path, 'utf8')
  const sha256 = createHash('sha256').update(html).digest('hex')
  expect(sha256).toBe('b5d87d4a00892edc0d9518729c6bc62902b818b0bfc6813926706e2ffb850427')
  // Parse inertly: retain every actual style block in document order, not script template strings.
  const styles = await page.evaluate(html => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('style')].map(node => node.outerHTML), html)
  expect(styles).toHaveLength(5)
  await page.setContent(styles.join('\n') + '<div class="modal-overlay open"><section class="modal"><div class="modal-head"><h2>Reference</h2><button class="btn icon">X</button></div><div class="modal-body">Body</div><div class="modal-foot"><button class="btn">Cancel</button><button class="btn primary">Save</button></div></section></div>')
  const matrix = []
  for (const width of [1440, 1280, 900, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const values = await page.locator('.modal').evaluate(node => {
      const s = getComputedStyle(node), body = getComputedStyle(node.querySelector('.modal-body')!), foot = getComputedStyle(node.querySelector('.modal-foot')!), rect = node.getBoundingClientRect()
      return { radius: s.borderRadius, border: s.borderWidth, width: rect.width, x: rect.x, shadow: s.boxShadow, bodyPadding: body.padding, footerPadding: foot.padding, gap: foot.gap }
    })
    expect(values.radius).toBe('18px'); expect(values.border).toBe('0px')
    expect(values.bodyPadding).toBe(width === 390 ? '15px' : '21px')
    const states = []
    for (const selector of ['.modal-head button', '.modal-foot button:first-child', '.modal-foot button:last-child']) {
      await page.hover(selector)
      const hover = await page.locator(selector).evaluate(node => { const s = getComputedStyle(node); return { background: s.backgroundColor, border: s.borderColor, color: s.color, cursor: s.cursor, padding: s.paddingInlineStart } })
      await page.mouse.move(0, 0); await page.keyboard.press('Tab')
      for (let i = 0; i < 10 && !await page.locator(selector).evaluate(node => node === document.activeElement); i++) await page.keyboard.press('Tab')
      const focus = await page.locator(selector).evaluate(node => ({ outline: getComputedStyle(node).outline, offset: getComputedStyle(node).outlineOffset }))
      states.push({ selector, hover, focus })
    }
    matrix.push({ width, values, states })
  }
  writeFileSync(`${evidence}/reference-r5.json`, JSON.stringify({ path, sha256, styleBlocks: styles.length, matrix }, null, 2))
})

// Additive R6 coverage: real host className utilities and sequential keyboard focus.
test('source component harness: close and footer host utility precedence', async ({ page }) => {
  await page.goto('/bounded-dialog.html')
  await page.getByRole('button', { name: 'Close override', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Override field')).toBeFocused()
  await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' && !a.pending))
  const states = []
  for (const label of ['Host close', 'Host footer']) {
    const target = dialog.getByRole('button', { name: label, exact: true })
    const read = () => target.evaluate(node => {
      const s = getComputedStyle(node)
      return { background: s.backgroundColor, radius: s.borderRadius, width: s.width, height: s.height, border: s.borderColor, outline: s.outline, offset: s.outlineOffset }
    })
    const base = await read()
    expect(base.background).toBe('rgb(250, 250, 253)')
    expect(parseFloat(base.radius)).toBeGreaterThan(1000)
    expect(base.width).toBe('32px'); expect(base.height).toBe('32px')
    expect(base.border).toBe('oklch(0.577 0.245 27.325)')
    await target.hover()
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' && !a.pending))
    const hover = await read()
    expect(hover.background).toBe('rgba(0, 0, 0, 0)')
    await page.mouse.move(0, 0)
    await page.keyboard.press('Tab')
    for (let i = 0; i < 80 && !await target.evaluate(node => node === document.activeElement); i++) await page.keyboard.press('Tab')
    await expect(target).toBeFocused()
    const focus = await read()
    expect(focus.outline).toBe('rgb(0, 0, 80) solid 2px'); expect(focus.offset).toBe('-1px')
    states.push({ label, base, hover, focus })
  }
  writeFileSync(`${evidence}/r6-host-close-footer.json`, JSON.stringify(states, null, 2))
})

test('source component harness: discard prompt preserves 14px radius', async ({ page }) => {
  await page.goto('/bounded-dialog.html')
  await page.getByRole('button', { name: 'Edit long record', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Long record', exact: true })
  await dialog.getByLabel('name', { exact: true }).fill('Dirty')
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog.getByText('Discard changes?', { exact: true })).toBeVisible()
  expect(await dialog.evaluate(node => getComputedStyle(node).borderRadius)).toBe('14px')
  await dialog.getByRole('button', { name: 'Continue Editing', exact: true }).click()
  expect(await dialog.evaluate(node => getComputedStyle(node).borderRadius)).toBe('18px')
  writeFileSync(`${evidence}/r6-discard-radius.json`, JSON.stringify({ discard: '14px', restored: '18px' }, null, 2))
})
