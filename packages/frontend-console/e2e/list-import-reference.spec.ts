import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { record } from './list-v2-evidence'

// Hash only: the original design and its title must remain private.
const pinnedSHA256 = 'b5d87d4a00892edc0d9518729c6bc62902b818b0bfc6813926706e2ffb850427'

test('C2a B02 original wrapper boundary only', { tag: '@reference' }, async ({ page }) => {
  const reference = process.env.WB_DIALOG_REFERENCE_HTML
  const expectedSHA256 = process.env.WB_DIALOG_REFERENCE_SHA256
  if (!reference || !expectedSHA256) throw new Error('WB_DIALOG_REFERENCE_HTML and WB_DIALOG_REFERENCE_SHA256 are required for the private reference path')
  expect(expectedSHA256, 'WB_DIALOG_REFERENCE_SHA256 must match the pinned original').toBe(pinnedSHA256)
  const hash = createHash('sha256')
  let size = 0
  try {
    for await (const bytes of createReadStream(reference)) { hash.update(bytes); size += bytes.length }
  } catch {
    throw new Error('WB_DIALOG_REFERENCE_HTML must name a readable private reference file')
  }
  const wrapperSHA = hash.digest('hex')
  expect(wrapperSHA, 'Private reference SHA-256 must match the pinned original').toBe(pinnedSHA256)
  record('reference', 'wrapper', { path: reference, sha256: wrapperSHA, size })
  // Preserve every boundary assertion, but never persist private page diagnostics.
  try {
    const mutations: string[] = []; page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) mutations.push(request.url()) })
    await page.goto(`file://${reference}#/passes`)
    const frame = page.frameLocator('iframe').first()
    const originalRows = await frame.locator('tbody').allTextContents()
    await frame.getByRole('button', { name: 'Importovat', exact: true }).click()
    const boundary = frame.getByRole('dialog', { name: 'Importovat karty', exact: true })
    await expect(boundary).toBeVisible()
    await expect(boundary).toContainText('Import z CSV umožňuje vytvořit i aktualizovat karty.')
    await expect(boundary).toContainText('Navazující mapování, kontrola duplicit a potvrzení importu nejsou součástí tohoto návrhu přehledu.')
    await expect(boundary.locator('input[type="file"]')).toHaveCount(0)
    await boundary.getByRole('button', { name: 'Zavřít', exact: true }).click(); await expect(boundary).not.toBeVisible()
    expect(await frame.locator('tbody').allTextContents()).toEqual(originalRows)
    expect(mutations).toEqual([])
  } catch {
    throw new Error('B02 private reference boundary assertion failed; private diagnostics suppressed')
  }
})
