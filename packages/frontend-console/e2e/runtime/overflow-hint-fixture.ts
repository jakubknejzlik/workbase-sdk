import { expect, type Page } from '@playwright/test'

// Exercise the product's Columns UI, not DOM/CSS manipulation. Settings display
// choices are deliberately in-memory, so each fresh context repeats this setup.
export async function narrowSettingsColumns(page: Page, displayLabel: string, pageName: 'members' | 'audit') {
  await page.getByRole('button', { name: displayLabel, exact: true }).click()
  const options = page.locator('[data-list-display-columns] [role="checkbox"]')
  await expect(options).toHaveCount(pageName === 'members' ? 3 : 4)
  for (let index = 0; index < await options.count(); index++) await options.nth(index).uncheck()
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-slot="table-container"] th')).toHaveCount(pageName === 'members' ? 2 : 1)
}
