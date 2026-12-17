import { visualMetrics, type ExpectedDisabled } from './dialog-visual-assertions'
import { expect, type Locator, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
export const evidence = process.env.C6_EVIDENCE ?? (() => { throw new Error('C6_EVIDENCE must point to a fresh run directory') })()
export async function chromeMetrics(dialog: Locator, footer: Locator) {
  const header = dialog.locator(':scope > [data-slot="dialog-header"]')
  const chrome = await header.evaluate(node => {
    const title = node.querySelector('[data-slot="dialog-title"]')!
    const close = node.querySelector('.wb-bounded-dialog-close')!
    const description = node.querySelector('[data-slot="dialog-description"]')
    const h = node.getBoundingClientRect(), t = title.getBoundingClientRect(), c = close.getBoundingClientRect()
    const range = document.createRange(); range.selectNodeContents(title)
    const titleTextLeftOffset = range.getBoundingClientRect().left - h.left
    const ts = getComputedStyle(title), cs = getComputedStyle(close), hs = getComputedStyle(node)
    return { headerAlign: hs.textAlign, titleAlign: ts.textAlign, titleLeftOffset: t.left - h.left, titleTextLeftOffset, titleFontSize: ts.fontSize, titleWeight: ts.fontWeight,
      headerPadding: hs.padding, title: t.toJSON(), close: c.toJSON(), closeBorderWidth: cs.borderWidth, closeBorderColor: cs.borderColor,
      closeRadius: cs.borderRadius, closeBackground: cs.backgroundColor, closeBackgroundImage: cs.backgroundImage, closeShadow: cs.boxShadow,
      closeIcon: close.querySelector('svg')!.getBoundingClientRect().toJSON(),
      sameRow: Math.abs((t.top + t.bottom) / 2 - (c.top + c.bottom) / 2) < 1,
      description: description ? { align: getComputedStyle(description).textAlign, top: description.getBoundingClientRect().top, left: description.getBoundingClientRect().left } : null }
  })
  const buttons = await footer.getByRole('button').evaluateAll(nodes => nodes.map(node => {
    const s = getComputedStyle(node), box = node.getBoundingClientRect()
    const rgb = (color: string) => {
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
      ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1)
      return '#' + [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(n => n.toString(16).padStart(2, '0')).join('')
    }
    return { label: node.textContent, background: rgb(s.backgroundColor), borderColor: rgb(s.borderColor), color: rgb(s.color), rawBackground: s.backgroundColor,
      borderWidth: s.borderWidth, radius: s.borderRadius, height: box.height, shadow: s.boxShadow, fontSize: s.fontSize, weight: s.fontWeight }
  }))
  return { ...chrome, buttons }
}
export function assertChrome(chrome: Awaited<ReturnType<typeof chromeMetrics>>, align = 'left') {
  expect(chrome.headerAlign).toBe(align); expect(chrome.titleAlign).toBe(align)
  expect(chrome.titleLeftOffset).toBe(21)
  expect(chrome.titleFontSize).toBe('17px'); expect(chrome.titleWeight).toBe('400')
  expect(chrome.headerPadding).toBe('17px 21px')
  expect(chrome.close.width).toBe(36); expect(chrome.close.height).toBe(40)
  expect(chrome.closeBorderWidth).toBe('1px'); expect(chrome.closeBorderColor).toBe('rgb(220, 220, 232)')
  expect(chrome.closeBackground).toBe('oklch(1 0 0)'); expect(chrome.closeRadius).toBe('8px'); expect(chrome.closeBackgroundImage).toBe('none'); expect(chrome.closeShadow).toBe('none')
  expect(chrome.closeIcon.width).toBe(16); expect(chrome.closeIcon.height).toBe(16); expect(chrome.sameRow).toBe(true)
  if (chrome.description) { expect(chrome.description.align).toBe(align); expect(chrome.description.top).toBeGreaterThanOrEqual(chrome.close.bottom) }
  for (const [index, button] of chrome.buttons.entries()) {
    expect(button.height).toBe(40); expect(button.radius).toBe('8px'); expect(button.borderWidth).toBe('1px'); expect(button.shadow).toBe('none')
    expect(button.background).toBe(index === 0 ? '#ffffff' : '#000050')
    expect(button.borderColor).toBe(index === 0 ? '#dcdce8' : '#000050')
    if (index > 0) expect(button.color).toBe('#ffffff')
  }
}
export async function dialogChrome(page: Page, dialog: Locator, footer: Locator, name: string, expectedDisabled?: ExpectedDisabled) {
  mkdirSync(evidence, { recursive: true })
  await expect(footer).toBeVisible()
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' && !animation.pending))
  const chrome = await chromeMetrics(dialog, footer)
  writeFileSync(`${evidence}/${name}-chrome.json`, JSON.stringify(chrome, null, 2))
  assertChrome(chrome)
  const measurements = []
  for (const [index, edge] of (['top', 'bottom', 'top'] as const).entries()) {
    await dialog.evaluate((node, edge) => { node.scrollTop = edge === 'top' ? 0 : node.scrollHeight }, edge)
    const geometry = await dialog.evaluate((node, footerSelector) => {
      const header = node.querySelector(':scope > [data-slot="dialog-header"]')!
      const footer = node.querySelector(footerSelector)!
      const style = getComputedStyle(node)
      return { dialog: node.getBoundingClientRect().toJSON(), header: header.getBoundingClientRect().toJSON(), footer: footer.getBoundingClientRect().toJSON(),
        scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
        paddingTop: parseFloat(style.scrollPaddingTop), paddingBottom: parseFloat(style.scrollPaddingBottom),
        headerPosition: getComputedStyle(header).position, footerPosition: getComputedStyle(footer).position,
        scrollers: [node, ...node.querySelectorAll('*')].filter(el => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight).length }
    }, '[data-slot="mutation-footer"], .flex.justify-end.gap-2:has(> button)')
    expect(geometry.dialog.height).toBeLessThanOrEqual(Math.min(page.viewportSize()!.height * .9, 850) + 1)
    expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight + 100)
    expect(geometry.scrollers).toBe(1)
    expect(geometry.headerPosition).toBe('sticky'); expect(geometry.footerPosition).toBe('sticky')
    expect(geometry.header.top).toBeGreaterThanOrEqual(geometry.dialog.top)
    expect(geometry.header.top).toBeGreaterThanOrEqual(0)
    expect(geometry.header.bottom).toBeLessThanOrEqual(page.viewportSize()!.height)
    expect(geometry.footer.top).toBeGreaterThanOrEqual(0)
    expect(geometry.footer.bottom).toBeLessThanOrEqual(page.viewportSize()!.height)
    expect(geometry.header.bottom).toBeLessThan(geometry.dialog.bottom)
    expect(geometry.footer.bottom).toBeLessThanOrEqual(geometry.dialog.bottom)
    expect(geometry.footer.top).toBeGreaterThan(geometry.header.bottom)
    expect(geometry.footer.bottom).toBeGreaterThan(geometry.dialog.bottom - 3)
    expect(geometry.paddingTop).toBeGreaterThan(geometry.header.height)
    expect(geometry.paddingBottom).toBeGreaterThan(geometry.footer.height)
    if (edge === 'bottom') expect(geometry.scrollTop).toBeGreaterThan(100)
    await expect(footer.getByRole('button').first()).toBeInViewport({ ratio: 1 })
    await expect(footer.getByRole('button').last()).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: `${evidence}/${name}-${index === 2 ? "top-restored" : edge}.png` })
    measurements.push({ edge, ...geometry, chrome })
  }
  writeFileSync(`${evidence}/${name}.json`, JSON.stringify(measurements, null, 2))
  if (/^(registry-(create|edit)|members-)/.test(name)) await visualMetrics(page, dialog, footer, `${evidence}/${name}-r5-visual.json`, expectedDisabled)
}
export async function tabTo(page: Page, target: Locator, max = 80) {
  for (let step = 0; step < max; step++) {
    if (await target.evaluate(node => node === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}
