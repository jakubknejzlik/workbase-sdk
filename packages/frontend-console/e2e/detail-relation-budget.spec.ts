import { test, expect } from '@playwright/test'
import setup, { origin } from './runtime/setup'
import en from '../src/locales/en.json' with { type: 'json' }
import cs from '../src/locales/cs.json' with { type: 'json' }

const RELATION_LIMIT = 8
let stop: (() => Promise<void>) | undefined
test.beforeAll(async () => { stop = await setup({ worker: 'detail-relation-budget-worker.ts', seed: 'detail-relation-budget-seed.ts' }) })
test.afterAll(async () => { await stop?.() })

const relationCount = (body: any) => Object.keys(body?.include ?? {}).length + (body?.labels?.length ?? 0)

for (const role of ['owner', 'viewer']) for (const width of [1440, 390]) for (const locale of ['en', 'cs'] as const) {
  test(`${role}/${width}/${locale}: detail with 7 to-one relations stays within the relation budget`, async ({ browser }) => {
    const labels = locale === 'en' ? en : cs
    const context = await browser.newContext({ baseURL: origin, viewport: { width, height: 1000 }, locale: locale === 'cs' ? 'cs-CZ' : 'en-US', extraHTTPHeaders: { Authorization: `Bearer w29-${role}-session` } })
    try {
      await context.addInitScript(language => localStorage.setItem('console-language', language), locale)
      const page = await context.newPage()
      const statuses: number[] = [], counts: number[] = []
      page.on('response', response => {
        if (new URL(response.url()).pathname !== '/query') return
        statuses.push(response.status())
        const body = response.request().postDataJSON()
        if (body?.entity === 'jobs' && body.where?.id) counts.push(relationCount(body))
      })
      const response = await page.goto('/o/org-a/e/jobs/job-a')
      expect(response?.ok()).toBe(true)
      for (let index = 0; index < 7; index++) await expect(page.getByText(`Related name ${index}`).first()).toBeVisible()
      expect(statuses.length).toBeGreaterThan(0)
      expect(statuses.filter(status => status < 200 || status > 299)).toEqual([])
      expect(counts.length).toBeGreaterThan(0)
      for (const count of counts) expect(count).toBeLessThanOrEqual(RELATION_LIMIT)
      console.log(`${role}/${width}/${locale}: /query responses=${statuses.length} all 2xx; jobs detail relation counts=${counts.join(',')}`)
      if (role === 'viewer') {
        // Read-only state is unchanged and the unreadable entity stays denied.
        await expect(page.getByRole('button', { name: labels.edit, exact: true })).toHaveCount(0)
        await page.goto('/o/org-a/e/groups/group-a')
        await expect(page.getByText('Hidden group')).toHaveCount(0)
        await expect(page.locator('.detail-fields')).toHaveCount(0)
      } else {
        await expect(page.getByRole('button', { name: labels.edit, exact: true })).toBeVisible()
      }
    } finally { await context.close() }
  })
}
