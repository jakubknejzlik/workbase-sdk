import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { dialogChrome, tabTo, evidence, chromeMetrics, assertChrome } from './dialog-assertions'
// Source component harness: preserved original eight-combination RegistryForm behavior.
for (const locale of ['en', 'cs'] as const) for (const width of [390, 1440, 1280, 900]) test(`RegistryForm ${locale}/${width}: bounded chrome, keyboard, native submit, dirty guard, nested focus and touch`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390 })
  const page = await context.newPage()
  try {
    await page.goto(`/bounded-dialog.html?locale=${locale}`)
    const cs = locale === 'cs'
    const fieldLabel = (index: number) => index === 0 ? cs ? 'Název' : 'name' : cs ? `Pole ${index - 1}` : `field${index - 1}`
    const trigger = page.getByRole('button', { name: cs ? 'Upravit dlouhý záznam' : 'Edit long record' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: cs ? 'Dlouhý záznam' : 'Long record', exact: true })
    const footer = dialog.locator('[data-slot="mutation-footer"]')
    const first = dialog.getByLabel(fieldLabel(0), { exact: true })
    await expect(first).toBeFocused()
    await dialogChrome(page, dialog, footer, `registry-${locale}-${width}`)
    await first.fill('Retained record')
    await footer.getByRole('button', { name: cs ? 'Zrušit' : 'Cancel', exact: true }).click()
    await expect(dialog.getByText(cs ? 'Zahodit změny?' : 'Discard changes?')).toBeVisible()
    await dialog.getByRole('button', { name: cs ? 'Pokračovat v úpravách' : 'Continue Editing' }).click()
    await expect(first).toHaveValue('Retained record')
    const nestedTrigger = dialog.getByRole('button', { name: 'Open nested' })
    await nestedTrigger.click()
    const nested = page.getByRole('dialog', { name: 'Nested record', exact: true })
    await expect(nested.getByLabel('Nested name')).toBeFocused()
    await expect(nested).toBeVisible()
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
    const nestedBox = await nested.boundingBox(), nestedField = await nested.getByLabel('Nested name').boundingBox()
    expect(nestedField!.y + nestedField!.height).toBeLessThanOrEqual(nestedBox!.y + nestedBox!.height - 16)
    for (const edge of ['top', 'bottom']) {
      await nested.evaluate((node, edge) => { node.scrollTop = edge === 'top' ? 0 : node.scrollHeight }, edge)
      await page.screenshot({ path: `${evidence}/nested-${locale}-${width}-${edge}.png` })
    }
    await expect(page.getByRole('dialog')).toHaveCount(2)
    const outerScroll = await dialog.evaluate(node => node.scrollTop)
    await page.keyboard.press('Escape')
    await expect(nested).toHaveCount(0)
    await expect(nestedTrigger).toBeFocused()
    expect(await dialog.evaluate(node => node.scrollTop)).toBe(outerScroll)
    if (width === 390) {
      await dialog.evaluate(node => { node.scrollTop = 0 })
      const bounds = await dialog.boundingBox()
      const client = await context.newCDPSession(page)
      const x = bounds!.x + bounds!.width / 2, y = bounds!.y + bounds!.height * .7
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      for (let i = 1; i <= 8; i++) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 35 }] })
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => dialog.evaluate(node => node.scrollTop)).toBeGreaterThan(50)
      await client.detach()
    }
    await first.focus()
    // Real Tab focus scrolling must place every field between sticky chrome.
    for (let i = 0; i < 29; i++) {
      const field = i === 0 ? first : dialog.getByLabel(fieldLabel(i), { exact: true })
      await expect(field).toBeFocused()
      const visible = await field.evaluate(node => {
        const root = node.closest('.wb-bounded-dialog')!
        const top = root.querySelector('[data-slot="dialog-header"]')!.getBoundingClientRect().bottom
        const bottom = root.querySelector('[data-slot="mutation-footer"]')!.getBoundingClientRect().top
        const box = node.getBoundingClientRect()
        return box.top >= top && box.bottom <= bottom
      })
      expect(visible).toBe(true)
      await page.keyboard.press('Tab')
    }
    const save = footer.getByRole('button', { name: cs ? 'Uložit' : 'Save', exact: true })
    await tabTo(page, save); await expect(save).toBeInViewport({ ratio: 1 })
    await save.click()
    await expect(footer.getByRole('button', { name: cs ? 'Ukládání…' : 'Saving…' })).toBeDisabled()
    await expect(footer.getByRole('button', { name: cs ? 'Zrušit' : 'Cancel' })).toBeDisabled()
    await page.keyboard.press('Escape'); await expect(dialog).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByLabel('Submissions')).toHaveText('1')
    await expect(trigger).toBeFocused()
    await trigger.click(); await dialog.getByLabel(fieldLabel(0), { exact: true }).fill('Native Enter')
    await dialog.getByLabel(fieldLabel(0), { exact: true }).press('Enter')
    await expect(page.getByLabel('Submissions')).toHaveText('2')
    await expect(dialog).toHaveCount(0)
  } finally { await context.close() }
})

for (const [trigger, focused] of [['Default focus', 'First candidate'], ['First hidden', 'Second candidate'], ['Host override', 'Second candidate'], ['All hidden', null]] as const) {
  test(`FormDialog autofocus: ${trigger}`, async ({ page }) => {
    await page.goto('/bounded-dialog.html')
    await page.getByRole('button', { name: trigger, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Autofocus', exact: true })
    await expect(dialog).toBeVisible()
    if (focused) await expect(dialog.getByLabel(focused)).toBeFocused()
    else {
      await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
      expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true)
    }
  })
}

for (const width of [1440, 390]) test(`Header host alignment and hidden close EN/${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/bounded-dialog.html')
  for (const align of ['left', 'right', 'center']) {
    await page.getByRole('button', { name: `Header ${align}`, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Header alignment', exact: true })
    await expect(dialog.getByLabel('Header body field')).toBeFocused()
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
    const metrics = await chromeMetrics(dialog, dialog.locator('[data-slot="mutation-footer"]'))
    writeFileSync(`${evidence}/header-${align}-en-${width}.json`, JSON.stringify(metrics, null, 2))
    await page.screenshot({ path: `${evidence}/header-${align}-en-${width}.png` })
    assertChrome(metrics, align)
    await dialog.getByRole('button', { name: 'Localized close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  // Render the host utilities through the real Button className API on mount;
  // changing DOM classes and reading mid-transition is not override evidence.
  await page.getByRole('button', { name: 'Header footer-host', exact: true }).click()
  const hostDialog = page.getByRole('dialog', { name: 'Header alignment', exact: true })
  await expect(hostDialog.getByLabel('Header body field')).toBeFocused()
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
  const host = await hostDialog.getByRole('button', { name: 'Save', exact: true }).evaluate(node => {
    const s = getComputedStyle(node)
    return { background: s.backgroundColor, borderColor: s.borderColor, height: s.height, radius: s.borderRadius, color: s.color, shadow: s.boxShadow, shadowToken: s.getPropertyValue('--tw-shadow') }
  })
  writeFileSync(`${evidence}/footer-host-en-${width}.json`, JSON.stringify(host, null, 2))
  await page.screenshot({ path: `${evidence}/footer-host-en-${width}.png` })
  expect(host.background).toBe('rgb(250, 250, 253)'); expect(host.height).toBe('32px')
  expect(host.borderColor).toBe('oklch(0.577 0.245 27.325)'); expect(host.color).toBe('rgb(0, 0, 80)')
  expect(parseFloat(host.radius)).toBeGreaterThan(1000); expect(host.shadowToken.trim()).toBe('0 0 #0000')
  await hostDialog.getByRole('button', { name: 'Localized close', exact: true }).click()
  await expect(hostDialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Header no-close', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Header alignment', exact: true })
  await expect(dialog.locator('.wb-bounded-dialog-close')).toHaveCount(0)
  await expect(dialog.getByLabel('Header body field')).toBeFocused()
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0)
})

// Synthetic regressions exercise the real oracle; product fixtures remain unchanged.
for (const scenario of ['unexpected disabled', 'unmet expectation', 'expected disabled was enabled'] as const) {
  test(`visual oracle rejects ${scenario}`, async ({ page }) => {
    const { visualMetrics } = await import('./dialog-visual-assertions')
    await page.goto('/bounded-dialog.html')
    await page.getByRole('button', { name: 'Visual default', exact: true }).click()
    const dialog = page.getByRole('dialog')
    const footer = dialog.locator('[data-slot="mutation-footer"]')
    await expect(dialog.getByLabel('Visual field')).toBeFocused()
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' && !a.pending))
    if (scenario === 'unexpected disabled') await footer.getByRole('button').first().evaluate(node => { (node as HTMLButtonElement).disabled = true })
    const name = scenario === 'unmet expectation' ? 'Missing Save' : 'Save'
    const expected = scenario === 'unexpected disabled' ? undefined : { name, makeDirty: async () => { throw new Error('makeDirty must not run in a negative case') } }
    const message = scenario === 'unexpected disabled' ? 'unexpected disabled control' : scenario === 'unmet expectation' ? 'expected disabled control Missing Save was not consumed' : 'expected disabled control Save was enabled'
    await expect(visualMetrics(page, dialog, footer, `${evidence}/negative-${scenario}.json`, expected)).rejects.toThrow(message)
    writeFileSync(`${evidence}/negative-${scenario}-result.json`, JSON.stringify({ scenario, expectedError: message, threwAsExpected: true }, null, 2))
  })
}
