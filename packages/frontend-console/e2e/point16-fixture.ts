import type { Page } from '@playwright/test'

/** Test-only comparable configuration: one quick select, same remaining actions.
 * Only console metadata changes; reads/writes still use the real local Worker.
 */
export async function point16Fixture(page: Page, fixture: 'existing' | 'comparable') {
  if (fixture === 'existing') return
  await page.route('**/o/org-a/console-model', async route => {
    const response = await route.fetch({ maxRetries: 1 })
    const metadata = await response.json()
    for (const entities of [metadata.model.entities, metadata.model.ui?.entities, metadata.console.entities, metadata.console.modelUi?.entities]) {
      const filter = entities?.worker?.list?.filter
      if (filter?.status) filter.status.placement = 'panel'
    }
    await route.fulfill({ response, json: metadata })
  })
}
