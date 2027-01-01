import { expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import { runtime, setup } from '@workbasehq/test-support/helpers'
import sample from '../../../core/test/fixtures/sample/config'
import { deliverAudit } from '../src/relay'

it.each([['with the trigger', false], ['without the trigger', true]] as const)('sets the webhook delivery time %s', async (_label, drop) => {
  await setup(sample)
  if (drop) await env.DB.prepare('DROP TRIGGER webhook_deliveries_created').run()
  const payload = JSON.stringify({ event_id: 'event-1', organization_id: 'org-a', operation: 'work_orders.created' })
  const row = { event_id: 'event-1', organization_id: 'org-a', payload }
  await env.DB.prepare('INSERT INTO audit_outbox (event_id,organization_id,payload,created_at) VALUES (?,?,?,?)').bind(row.event_id, row.organization_id, payload, '2030-01-01T00:00:00.000Z').run()
  const now = Date.parse('2030-01-02T03:04:05.000Z')
  await deliverAudit({ ...runtime(), WEBHOOK_EVENTS: 'work_orders.created' }, row, { now, sink: { insert: async () => {} } as never })
  expect(await env.DB.prepare('SELECT event_id,created_at,next_attempt_at FROM webhook_deliveries').all().then(result => result.results))
    .toEqual([{ event_id: 'event-1', created_at: '2030-01-02T03:04:05.000Z', next_attempt_at: '2030-01-02T03:04:05.000Z' }])
})
