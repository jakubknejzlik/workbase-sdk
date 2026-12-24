import { test, expect, type Locator } from '@playwright/test'
import setup, { origin } from './runtime/setup'
import { dialogChrome, tabTo } from '../../ui/test/browser/dialog-assertions'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }
let stop: (() => Promise<void>) | undefined
test.beforeEach(async () => { stop = await setup({ worker: 'worker-invitation-worker.ts', seed: 'worker-invitation-seed.ts' }) })
test.afterEach(async () => { await stop?.() })
// Actual SDK Members actions are short today. Expand only their body with inert
// synthetic paragraphs to reproduce the long-content regression without changing
// production markup, form ownership, labels, pending state or authority checks.
async function overflow(footer: Locator) {
  await footer.evaluate(node => {
    const text = document.createElement('div')
    for (let i = 0; i < 35; i++) { const p = document.createElement('p'); p.textContent = `Synthetic extended member instructions ${i + 1}. Review invitation details.`; text.append(p) }
    node.before(text)
  })
}
for (const locale of ['en', 'cs'] as const) for (const width of [390, 1440, 1280, 900]) test(`Members ${locale}/${width}: invite native footer and non-form delivery sticky actions retain pending`, async ({ browser }) => {
  const labels = locale === 'cs' ? cs : en
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, extraHTTPHeaders: { Authorization: 'Bearer worker-admin-session' } })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (/Content Security Policy|Refused to/.test(message.text())) errors.push(message.text()) })
  try {
    await context.addInitScript(language => localStorage.setItem('console-language', language), locale)
    await page.goto('/o/org-a/settings/workspace-members')
    const trigger = page.getByRole('button', { name: labels.inviteUser, exact: true }).first()
    await trigger.click()
    const dialog = page.getByRole('dialog')
    const footer = dialog.locator('.flex.justify-end.gap-2:has(> button)')
    const email = `bounded-${locale}-${width}@example.test`
    await dialog.getByLabel(labels.email, { exact: true }).fill(email)
    await overflow(footer)
    await dialogChrome(page, dialog, footer, `members-invite-${locale}-${width}`)
    const send = footer.getByRole('button', { name: labels.inviteSend, exact: true })
    await expect(send).toHaveAttribute('type', 'submit')
    expect(await send.evaluate(node => !!node.closest('form'))).toBe(true)
    await dialog.getByLabel(labels.email, { exact: true }).focus()
    await tabTo(page, send); await expect(send).toBeInViewport({ ratio: 1 })
    // Observe and hold a real native submission while checking pending chrome.
    let release!: () => void, entered!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const requested = new Promise<void>(resolve => { entered = resolve })
    await page.route('**/orgs/org-a/invitations', async route => {
      if (route.request().method() === 'POST') { entered(); await gate }
      await route.continue()
    })
    await dialog.getByLabel(labels.email, { exact: true }).press('Enter')
    await requested
    await expect(footer.getByRole('button', { name: labels.inviteSending, exact: true })).toBeDisabled()
    await expect(footer.getByRole('button', { name: labels.cancel, exact: true })).toBeDisabled()
    await expect(footer.getByRole('button', { name: labels.inviteSending, exact: true })).toHaveAttribute('aria-busy', 'true')
    await page.keyboard.press('Escape'); await expect(dialog).toBeVisible()
    release()
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await page.getByRole('button', { name: labels.memberActions.replace('{{name}}', email), exact: true }).click()
    await page.getByRole('menuitem', { name: labels.inviteDelivery, exact: true }).click()
    await expect(dialog.getByRole('status')).toHaveText(labels.inviteDelivery_failed)
    const deliveryFooter = dialog.locator('.flex.justify-end.gap-2:has(> button)')
    expect(await deliveryFooter.evaluate(node => !!node.closest('form'))).toBe(false)
    await overflow(deliveryFooter)
    await dialogChrome(page, dialog, deliveryFooter, `members-delivery-${locale}-${width}`)
    let retryRelease!: () => void, retryEntered!: () => void
    const retryGate = new Promise<void>(resolve => { retryRelease = resolve })
    const retryRequest = new Promise<void>(resolve => { retryEntered = resolve })
    await page.route('**/retry-delivery', async route => { retryEntered(); await retryGate; await route.continue() })
    const retry = deliveryFooter.getByRole('button', { name: labels.inviteRetryDelivery, exact: true })
    await tabTo(page, retry); await retry.click()
    await retryRequest
    await expect(deliveryFooter.getByRole('button', { name: labels.inviteSending, exact: true })).toBeDisabled()
    await expect(deliveryFooter.getByRole('button', { name: labels.close, exact: true })).toBeDisabled()
    await page.keyboard.press('Escape'); await expect(dialog).toBeVisible()
    retryRelease()
    await expect(dialog.getByRole('status')).toHaveText(labels.inviteDelivery_delivered)
    await expect(deliveryFooter.getByRole('button', { name: labels.close, exact: true })).toBeEnabled()
    await deliveryFooter.getByRole('button', { name: labels.close, exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(errors).toEqual([])
  } finally { await context.close() }
})
