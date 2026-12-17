import { test, expect, type Page, type BrowserContext } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import setup, { origin } from './runtime/setup'
import cs from '../src/locales/cs.json' with { type: 'json' }

const evidence = process.env.ROW_INVITATIONS_SCREENSHOTS ?? 'test-results/row-invitations/screenshots'
const trigger = (page: Page) => page.locator('[data-application-access]').getByRole('button', { name: new RegExp(cs.rowAccessActions) })
async function openAccess(page: Page, state: 'no_account' | 'invited' | 'expired' | 'signed_in') {
  await expect(trigger(page)).toHaveAccessibleName(new RegExp(cs[`rowAccess_${state}`]))
  await trigger(page).click()
  await expect(page.getByRole('menu').locator('[data-slot="dropdown-menu-label"]')).toHaveText(cs[`rowAccess_${state}`])
}
async function copyInvitation(page: Page) {
  await openAccess(page, 'invited')
  await page.getByRole('menuitem', { name: cs.rowInvite_copy, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: cs.rowInvite_copy, exact: true }).click()
  await expect(dialog).toBeHidden()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(new URL(copied).origin).toBe(origin)
  expect(new URL(copied).pathname).toBe('/invitations/accept')
  expect(new URL(copied).searchParams.get('token')).toBeTruthy()
  return copied
}
async function restrictedNavigation(context: BrowserContext, name: string) {
  const page = await context.newPage()
  await page.goto('/o/org-a/e/people')
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: name === 'Lenka' ? 'Petra' : 'Lenka', exact: true })).toHaveCount(0)
  const nav = page.getByRole('navigation', { name: 'Hlavní navigace', exact: true })
  await expect(nav.getByRole('link', { name: 'Pracovníci', exact: true })).toBeVisible()
  await expect(nav.getByRole('link')).toHaveCount(1)
  await expect(page.getByRole('button', { name: cs.rowInvite_copy })).toHaveCount(0)
  return page
}

test.describe('original existing-member seed', () => {
  let stop: (() => Promise<void>) | undefined
  test.beforeAll(async () => { stop = await setup({ worker: 'row-invitations-worker.ts', seed: 'row-invitations-seed.ts' }); mkdirSync(evidence, { recursive: true }) })
  test.afterAll(async () => { await stop?.() })
  test('176b existing eligible member uses explicit Link in the compact detail picker', async ({ browser }, testInfo) => {
    const owner = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { Authorization: 'Bearer row-owner-session' } })
    const recipient = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { Authorization: 'Bearer row-member-session' } })
    const page = await owner.newPage()
    try {
      await page.goto('/o/org-a/e/people/one')
      await openAccess(page, 'no_account')
      await page.getByRole('menuitem', { name: cs.rowFindMember, exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('combobox', { name: cs.rowFindQuery }).fill('member@example.test')
      const option = dialog.getByRole('option', { name: /member@example\.test/ })
      await expect(option).toBeVisible()
      // #91: a known eligible member cannot be invited through this picker.
      await expect(dialog.getByRole('button', { name: cs.rowFindSend, exact: true })).toBeDisabled()
      testInfo.annotations.push({ type: 'STOP', description: 'Original existing-member Invite is unavailable under #91; this test covers explicit Link only.' })
      await page.screenshot({ path: `${evidence}/existing-member-invite-stop.png`, fullPage: true })
      await option.click()
      await expect(dialog.getByRole('button', { name: cs.rowInvite_link, exact: true })).toBeEnabled()
      await dialog.getByRole('button', { name: cs.rowInvite_link, exact: true }).click()
      await expect(dialog).toBeHidden()
      await openAccess(page, 'signed_in')
      await page.keyboard.press('Escape')
      const status = await owner.request.get('/orgs/org-a/row-access/people/one', { headers: { 'X-Organization-Id': 'org-a' } })
      expect(status.status()).toBe(200)
      expect(await status.json()).toMatchObject({ state: 'signed_in', linked_accounts: [{ id: 'member' }] })
      await testInfo.attach('existing-member-invitation-boundary', { body: '#91 decision 6918871907: UI offers explicit immediate Link; invite-existing-member acceptance remains backend-only in row-invitations.test.ts, test ^176 existing member confirms:.', contentType: 'text/plain' })
      const memberPage = await restrictedNavigation(recipient, 'Lenka')
      await memberPage.screenshot({ path: `${evidence}/explicit-link-navigation.png`, fullPage: true })
      await memberPage.setViewportSize({ width: 390, height: 844 })
      await expect(memberPage.getByRole('link', { name: 'Lenka', exact: true })).toBeVisible()
      await memberPage.screenshot({ path: `${evidence}/explicit-link-mobile.png`, fullPage: true })
    } finally { await owner.close(); await recipient.close() }
  })
})

// The original member and memberships remain intact. This separate fixture adds
// only an authenticated, verified account without organization membership.
test.describe('additional non-member recipient', () => {
  let stop: (() => Promise<void>) | undefined
  test.beforeAll(async () => { stop = await setup({ worker: 'row-invitations-worker.ts', seed: 'row-invitations-recipient-seed.ts' }); mkdirSync(evidence, { recursive: true }) })
  test.afterAll(async () => { await stop?.() })
  test('176b Czech console filters expired invitations, copies, resends and restricts accepted member navigation', async ({ browser, request }, testInfo) => {
    const owner = await browser.newContext({ baseURL: origin, permissions: ['clipboard-read', 'clipboard-write'], extraHTTPHeaders: { Authorization: 'Bearer row-owner-session' } })
    const recipient = await browser.newContext({ baseURL: origin, extraHTTPHeaders: { Authorization: 'Bearer row-new-recipient-session' } })
    const page = await owner.newPage()
    try {
      await page.goto('/o/org-a/e/people/one')
      await openAccess(page, 'no_account')
      await page.getByRole('menuitem', { name: cs.rowFindMember, exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('combobox', { name: cs.rowFindQuery }).fill('new-recipient@example.test')
      await expect(dialog.getByRole('button', { name: cs.rowFindSend, exact: true })).toBeEnabled()
      await expect(dialog.getByRole('option')).toHaveCount(0)
      await dialog.getByRole('button', { name: cs.rowFindSend, exact: true }).click()
      await expect(dialog).toBeHidden()
      await openAccess(page, 'invited')
      await page.keyboard.press('Escape')
      const before = await owner.request.get('/orgs/org-a/row-access/people/one', { headers: { 'X-Organization-Id': 'org-a' } })
      expect(await before.json()).toMatchObject({ state: 'invited', linked_accounts: [] })
      const copied = await copyInvitation(page)
      const token = new URL(copied).searchParams.get('token')!
      expect((await request.post(`${origin}/__test/expire`, { headers: { Authorization: 'Bearer row-local-control' } })).ok()).toBe(true)
      await page.reload()
      await openAccess(page, 'expired')
      await expect(page.getByRole('menuitem', { name: cs.rowInvite_copy, exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      const memberPage = await recipient.newPage()
      await memberPage.goto(copied)
      await expect(memberPage.getByRole('alert')).toHaveText(cs.invitationExpired)
      await memberPage.screenshot({ path: `${evidence}/recipient-expired.png`, fullPage: true })
      const browserFetch = (path: string, token?: string) => memberPage.evaluate(async ({ path, token }) => {
        const response = await fetch(path, token === undefined ? { headers: { 'X-Organization-Id': 'org-a' } } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })
        return { status: response.status, body: await response.json() }
      }, { path, token })
      const assertNonMember = async () => {
        // /me is derived from memberships, not users.organization_id.
        const me = await browserFetch('/me')
        expect(me.status, 'STOP: recipient must have an authenticated identity').toBe(200)
        expect(me.body.user.id).toBe('new-recipient')
        expect(me.body.memberships, 'STOP: fixture must have no membership before acceptance').toEqual([])
        const denied = await browserFetch('/api/people')
        expect(denied.status, 'STOP: users.organization_id must not grant access').toBe(403)
        expect(denied.body.error).toBe('organization_forbidden')
        await testInfo.attach('recipient-negative-precondition', { body: JSON.stringify({ me, denied }), contentType: 'application/json' })
      }
      await assertNonMember()
      const expired = await browserFetch('/invitations/accept', token)
      expect(expired.status).toBe(410)
      expect(expired.body.error).toBe('invitation_expired')
      await page.goto('/o/org-a/e/people')
      await page.getByLabel('Stav přístupu', { exact: true }).selectOption('expired')
      await expect(page.getByRole('link', { name: 'Lenka', exact: true })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Petra', exact: true })).toHaveCount(0)
      await expect(page.getByRole('columnheader', { name: cs.rowAccess, exact: true })).toBeVisible()
      await page.reload()
      await expect(page.getByLabel('Stav přístupu', { exact: true })).toHaveValue('expired')
      await page.screenshot({ path: `${evidence}/expired-filter.png`, fullPage: true })
      await page.getByRole('link', { name: 'Lenka', exact: true }).click()
      await openAccess(page, 'expired')
      await page.getByRole('menuitem', { name: cs.rowInvite_resend, exact: true }).click()
      await dialog.getByRole('button', { name: cs.rowInvite_resend, exact: true }).click()
      await expect(dialog).toBeHidden()
      await openAccess(page, 'invited')
      await page.keyboard.press('Escape')
      const fresh = await copyInvitation(page)
      expect(fresh).not.toBe(copied)
      const freshToken = new URL(fresh).searchParams.get('token')!
      expect(freshToken).not.toBe(token)
      await memberPage.goto(copied)
      await expect(memberPage.getByRole('alert')).toHaveText(cs.invitationInvalid)
      await memberPage.screenshot({ path: `${evidence}/recipient-old-token.png`, fullPage: true })
      const old = await browserFetch('/invitations/accept', token)
      expect(old.status).toBe(404)
      expect(old.body.error).toBe('invitation_not_found')
      await memberPage.goto(fresh)
      await expect(memberPage.getByRole('button', { name: cs.acceptInvitation, exact: true })).toBeVisible()
      await assertNonMember()
      const accepted = memberPage.waitForResponse(response => response.request().method() === 'POST' && /\/invitations(?:\/[^/]+)?\/accept$/.test(new URL(response.url()).pathname))
      await memberPage.getByRole('button', { name: cs.acceptInvitation, exact: true }).click()
      expect((await accepted).status()).toBe(201)
      await expect(memberPage.getByRole('heading', { name: cs.p10JoinedTitle, exact: true })).toBeVisible()
      const joined = await browserFetch('/me')
      expect(joined.status).toBe(200)
      expect(joined.body.memberships).toEqual([{ organization_id: 'org-a', name: 'Test organizace', role: 'member' }])
      await testInfo.attach('recipient-membership-after-acceptance', { body: JSON.stringify(joined), contentType: 'application/json' })
      const after = await owner.request.get('/orgs/org-a/row-access/people/one', { headers: { 'X-Organization-Id': 'org-a' } })
      expect(after.status()).toBe(200)
      expect(await after.json()).toMatchObject({ state: 'signed_in', linked_accounts: [{ id: 'new-recipient' }] })
      const navigationPage = await restrictedNavigation(recipient, 'Lenka')
      await navigationPage.screenshot({ path: `${evidence}/member-navigation.png`, fullPage: true })
      await navigationPage.setViewportSize({ width: 390, height: 844 })
      await expect(navigationPage.getByRole('link', { name: 'Lenka', exact: true })).toBeVisible()
      await navigationPage.screenshot({ path: `${evidence}/member-mobile.png`, fullPage: true })
    } finally { await owner.close(); await recipient.close() }
  })
})
