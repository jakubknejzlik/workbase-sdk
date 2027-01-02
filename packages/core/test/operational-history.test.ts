import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { setup, runtime, request, json } from '@workbasehq/test-support/helpers'
import sample from './fixtures/sample/config'
import { createApp } from '../src/app'
import { KernelRegistry } from '../src/kernel/registry'
import { createWorkflowRegistry, D1WorkflowRuntime } from '../src/workflow-runtime'
import { defineAtomicOperation } from '../src/execution/atomic'
import { D1AtomicStore } from '../src/execution/d1'
import { outboxInsert } from '../src/execution/outbox'
import { outboxStatement } from '../src/events'
import { makeEvent } from '../src/audit-event'
import { dispatchWebhooks } from '../src/relay'
import { opsStatus, recordRelayRun } from '../src/ops'
import { failureHistory, MAX_RELAY_HISTORY, pendingHistory, settlePendingHistory } from '../src/operational-history'

const operation = defineAtomicOperation({ name: 'clients/history', permission: { entity: 'clients', operation: 'create' }, input: z.object({}), plan: () => { throw new Error('unused') } })
const config = { ...sample, commands: [...sample.commands, operation.name] }
const definitions = createWorkflowRegistry([{ name: 'clients/history', version: '1', input: z.object({}), steps: [{ id: 'effect', operation, sideEffect: false, policy: { maxAttempts: 2, backoffMs: 0, timeoutMs: 1000, deadlineMs: 60000 }, run: async () => { throw new Error('synthetic step failure') } }] }])
const settings = () => ({ ...runtime(), WEBHOOK_EVENTS: 'test.created', WEBHOOK_URL: 'https://example.test', WEBHOOK_ALLOWED_HOSTS: 'example.test' })
const poison = 'secret=synthetic-token https://example.test/?token=synthetic'
const tables = ['audit_outbox', 'webhook_deliveries', 'email_outbox', '_ops_relay_run'] as const

beforeEach(async () => { await setup(config) })
afterEach(() => { vi.useRealTimers() })

async function dropEvidenceTriggers() {
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND (name LIKE '%\\_evidence\\_%' ESCAPE '\\')").all<{ name: string }>()
  expect(results).toHaveLength(8)
  for (const { name } of results) await env.DB.prepare(`DROP TRIGGER ${name}`).run()
}

const event = (id: string) => {
  const result = makeEvent(new KernelRegistry(config).config, { organizationId: 'org-a', actor: { type: 'user', id: 'owner-a' }, role: 'owner', correlationId: 'history' }, 'test.created', 'clients', id)
  result.event_id = id
  return result
}
/** A pending row as the application writes it, then aged to the wanted number of attempts. */
async function webhook(id: string, attempts: number) {
  await env.DB.prepare(`INSERT INTO webhook_deliveries (event_id,organization_id,payload,next_attempt_at,operational_history) VALUES (?,'org-a','{}','2000-01-01',${pendingHistory('webhook_deliveries')})`).bind(id).run()
  await env.DB.prepare('UPDATE webhook_deliveries SET attempts=? WHERE event_id=?').bind(attempts, id).run()
}

/** Every history of every row, keyed by a label that does not depend on generated identifiers or time. */
async function histories() {
  const result: Record<string, string[]> = {}
  for (const table of tables) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${table}`).all<Record<string, any>>()
    result[table] = results.map(row => {
      const entries = (JSON.parse(row.operational_history) as Record<string, unknown>[]).map(({ occurred_at, ...entry }) => {
        expect(occurred_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
        return entry
      })
      const payload = table === 'audit_outbox' ? JSON.parse(row.payload) : undefined
      const label = table === 'audit_outbox' ? `${payload.operation}` : table === 'email_outbox' ? row.subject : table === '_ops_relay_run' ? 'relay' : row.event_id
      return `${label} ${JSON.stringify(entries)}`
    }).sort()
  }
  return result
}

async function runEveryWriter() {
  const kernel = new KernelRegistry(config)
  const app = createApp(config, runtime(), { workflows: definitions })
  // CRUD, workflow runtime (start, step failure) and the unit of the atomic executor.
  expect((await request(app, '/api/clients', 'POST', { name: 'Synthetic client' })).status).toBe(201)
  const { id } = await json(await request(app, '/workflows/clients/history', 'POST', { idempotencyKey: 'history' }, 'dispatcher-a'))
  await new D1WorkflowRuntime(runtime(), kernel.config, definitions).continueRun(id)
  expect(await env.DB.prepare('SELECT status FROM workflow_runs WHERE id=?').bind(id).first('status')).toBe('failed')
  // The exported statement helper.
  await outboxStatement(env.DB, event('statement'), '1=1', config).run()

  // Audit relay: the failure update and the webhook intent.
  const deliverable = event('delivered')
  await outboxStatement(env.DB, deliverable, '1=1', config).run()
  const row = { event_id: deliverable.event_id, organization_id: 'org-a', payload: JSON.stringify(deliverable) }
  await expect(kernel.audit!.deliver(settings(), row, { sink: { insert: async () => { throw new Error(poison) } } })).rejects.toThrow('audit_delivery_failed')
  await kernel.audit!.deliver(settings(), row)
  // A duplicate delivery adds neither a webhook row nor an entry.
  await kernel.audit!.deliver(settings(), row)

  // Webhook dispatcher: interrupted, retried, terminal and successful attempts.
  await webhook('interrupted', 5)
  await webhook('terminal', 4)
  const now = Date.now()
  await dispatchWebhooks(settings(), { now, fetcher: async () => { throw new Error(poison) } })
  await dispatchWebhooks(settings(), { now: now + 60000, fetcher: async () => new Response(null, { status: 204 }) })

  // Mail: pending, provider failure then success, provider timeout and a stale lease.
  const intent = async (mailId: string) => {
    const statement = kernel.mailOutbox.intent({ id: mailId, organizationId: 'org-a', recipient: 'synthetic@example.test', subject: mailId, body: 'b', text: 't', html: 'h', expiresAt: new Date(Date.now() + 3_600_000).toISOString() })
    await env.DB.prepare(statement.sql).bind(...statement.bindings!).run()
  }
  const mail = (send: () => Promise<unknown>) => ({ ...runtime(), EMAIL: { send: async () => { await send(); return { messageId: 'synthetic' } } }, EMAIL_FROM: 'synthetic@example.test' })
  await intent('retried')
  await kernel.mailOutbox.deliver(mail(async () => { throw new Error(poison) }), kernel.config, 'retried', async () => true)
  await kernel.mailOutbox.retry(mail(async () => {}), kernel.config, 'retried', async () => true)
  await intent('stale')
  await env.DB.prepare("UPDATE email_outbox SET delivery_status='sending',attempts=1,lease_until='2000-01-01' WHERE id='stale'").run()
  await kernel.mailOutbox.retry(mail(async () => {}), kernel.config, 'stale', async () => true)
  await intent('timeout')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  let started!: () => void
  const sending = new Promise<void>(resolve => { started = resolve })
  const delivery = kernel.mailOutbox.deliver(mail(() => { started(); return new Promise<void>(() => {}) }), kernel.config, 'timeout', async () => true)
  await sending
  await vi.advanceTimersByTimeAsync(61_000)
  await delivery
  vi.useRealTimers()

  // Relay runs: the insert and the update.
  const metrics = { backlog: 2, oldestAgeSeconds: 30, failed: 1, delivered: 0, webhookDelivered: 0, errors: 1 }
  await recordRelayRun(runtime(), metrics)
  await recordRelayRun(runtime(), { ...metrics, backlog: 0, oldestAgeSeconds: null })
  return histories()
}

const pending = { state: 'pending', error_code: 'backlog_pending', attempts: 0 }
const entries = (...list: object[]) => JSON.stringify(list)

it('writes the same history through every writer with and without the triggers', async () => {
  const withTriggers = await runEveryWriter()
  await setup(config)
  await dropEvidenceTriggers()
  const withoutTriggers = await runEveryWriter()
  expect(withoutTriggers).toEqual(withTriggers)

  expect(withoutTriggers.webhook_deliveries).toEqual([
    `delivered ${entries(pending, { state: 'pending', error_code: 'delivery_failed', attempts: 1 })}`,
    `interrupted ${entries(pending, { state: 'failed', error_code: 'delivery_interrupted', attempts: 5 })}`,
    `terminal ${entries(pending, { state: 'failed', error_code: 'delivery_failed', attempts: 5 })}`,
  ])
  expect(withoutTriggers.email_outbox).toEqual([
    `retried ${entries(pending, { state: 'failed', error_code: 'email_send_failed', attempts: 1 })}`,
    `stale ${entries(pending, { state: 'failed', error_code: 'email_send_timeout', attempts: 1 })}`,
    `timeout ${entries(pending, { state: 'failed', error_code: 'email_send_timeout', attempts: 1 })}`,
  ])
  expect(withoutTriggers._ops_relay_run).toEqual([`relay ${entries(
    { backlog: 2, oldest_age_seconds: 30, failed: 1, delivered: 0, webhook_delivered: 0, errors: 1 },
    { backlog: 0, oldest_age_seconds: null, failed: 1, delivered: 0, webhook_delivered: 0, errors: 1 },
  )}`])
  const audit = withoutTriggers.audit_outbox
  for (const name of ['create', 'workflow.started', 'workflow.step.failed', 'workflow.failed']) expect(audit.some(value => value.includes(name))).toBe(true)
  expect(audit).toContain(`test.created ${entries(pending, { state: 'failed', error_code: 'audit_delivery_failed', attempts: 1 })}`)
  // Every other row has exactly its pending entry: nothing is missing or doubled.
  for (const value of audit) expect(value.endsWith(entries(pending)) || value.includes('audit_delivery_failed')).toBe(true)
})

it.each([false, true])('leaves no history entry for a refused or rolled back write (triggers dropped: %s)', async dropped => {
  if (dropped) await dropEvidenceTriggers()
  await outboxStatement(env.DB, event('existing'), '1=1', config).run()
  await webhook('existing', 0)
  const before = await histories()
  await outboxStatement(env.DB, event('refused'), '0', config).run()
  const fail = env.DB.prepare("INSERT INTO organizations(id,name) VALUES ('org-a','duplicate')")
  const added = outboxInsert(event('rolled-back'), true)
  await expect(env.DB.batch([
    env.DB.prepare(added.sql).bind(...added.bindings!),
    env.DB.prepare(settlePendingHistory('audit_outbox', 'rolled-back').sql).bind('rolled-back'),
    env.DB.prepare(`UPDATE webhook_deliveries SET state='failed',last_error='delivery_failed',${failureHistory('webhook_deliveries', 'failed', 'delivery_failed')} WHERE event_id='existing'`),
    env.DB.prepare(`UPDATE audit_outbox SET last_error='audit_delivery_failed',${failureHistory('audit_outbox', 'failed', 'audit_delivery_failed')} WHERE event_id='existing'`),
    fail,
  ])).rejects.toThrow()
  await expect(new D1AtomicStore(env.DB).run({ runId: 'refused', rules: [{ name: 'refused', statements: [outboxInsert(event('guarded'), true, { sql: '0' })] }] })).rejects.toThrow()
  expect(await histories()).toEqual(before)
  expect(await env.DB.prepare('SELECT count(*) AS count FROM audit_outbox').first('count')).toBe(1)
})

it.each([false, true])('records a run and keeps a bounded relay history when the stored value is just below the D1 limit (triggers dropped: %s)', async dropped => {
  if (dropped) await dropEvidenceTriggers()
  const metrics = { backlog: 0, oldestAgeSeconds: null, failed: 0, delivered: 0, webhookDelivered: 0, errors: 0 }
  await recordRelayRun(runtime(), metrics)
  const old = Array.from({ length: 13_000 }, (_, index) => ({ occurred_at: '2026-11-17T00:00:00.000Z', backlog: index, oldest_age_seconds: null, failed: 0, delivered: 0, webhook_delivered: 0, errors: 0 }))
  // Fill the oldest entry so that one more entry would pass 2,000,000 bytes. Local D1 does not enforce that limit.
  const size = JSON.stringify(old).length
  const stored = JSON.stringify([{ ...old[0], fill: 'x'.repeat(1_999_950 - size) }, ...old.slice(1)])
  await env.DB.prepare('UPDATE _ops_relay_run SET operational_history=? WHERE id=1').bind(stored).run()

  await recordRelayRun(runtime(), { ...metrics, backlog: 70_001 })
  await recordRelayRun(runtime(), { ...metrics, backlog: 70_002 })
  const { lastRun } = await opsStatus(runtime(), config)
  expect(lastRun).toMatchObject({ backlog: 70_002 })
  const expected = [...Array.from({ length: MAX_RELAY_HISTORY - 2 }, (_, index) => old.length - (MAX_RELAY_HISTORY - 2) + index), 70_001, 70_002]
  expect(lastRun!.history.map((entry: { backlog: number }) => entry.backlog)).toEqual(expected)
  // Entries with the largest numbers still fit into one exported INSERT.
  const largest = { ...old[0], backlog: Number.MAX_SAFE_INTEGER, oldest_age_seconds: Number.MAX_SAFE_INTEGER, failed: Number.MAX_SAFE_INTEGER, delivered: Number.MAX_SAFE_INTEGER, webhook_delivered: Number.MAX_SAFE_INTEGER, errors: Number.MAX_SAFE_INTEGER }
  expect(JSON.stringify(Array(MAX_RELAY_HISTORY).fill(largest)).length).toBeLessThan(95_000)
})

it('adds nothing when an ignored duplicate insert meets a row without entries', async () => {
  await dropEvidenceTriggers()
  // A row from before the evidence migration has an empty history.
  await env.DB.prepare("INSERT INTO webhook_deliveries (event_id,organization_id,payload,next_attempt_at) VALUES ('old','org-a','{}','2000-01-01')").run()
  const settle = settlePendingHistory('webhook_deliveries', 'old', true)
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO webhook_deliveries (event_id,organization_id,payload,next_attempt_at) VALUES ('old','org-a','{}','2000-01-01')"),
    env.DB.prepare(settle.sql).bind(...settle.bindings!),
  ])
  expect(await env.DB.prepare("SELECT operational_history FROM webhook_deliveries WHERE event_id='old'").first('operational_history')).toBe('[]')
})

it('stores an unknown error text as the generic code once the triggers are gone', async () => {
  await dropEvidenceTriggers()
  await outboxStatement(env.DB, event('unknown'), '1=1', config).run()
  await webhook('unknown', 0)
  await env.DB.prepare(`INSERT INTO email_outbox (id,organization_id,recipient,subject,body,created_at,operational_history) VALUES ('unknown','org-a','synthetic@example.test','unknown','b','now',${pendingHistory('email_outbox')})`).run()
  for (const [table, key, code] of [['audit_outbox', 'event_id', 'audit_delivery_failed'], ['webhook_deliveries', 'event_id', 'delivery_failed'], ['email_outbox', 'id', 'email_send_failed']] as const) {
    await env.DB.prepare(`UPDATE ${table} SET last_error=?,${failureHistory(table, 'failed', poison)} WHERE ${key}='unknown'`).bind(poison).run()
    const history = await env.DB.prepare(`SELECT operational_history FROM ${table} WHERE ${key}='unknown'`).first<string>('operational_history')
    expect(JSON.parse(history!).at(-1)).toMatchObject({ error_code: code })
    expect(history).not.toContain('synthetic-token')
  }
})

it('writes audit events in a composition without the audit plugin, which has no history column', async () => {
  const withoutAudit = { ...config, plugins: config.plugins!.filter(plugin => plugin.name !== 'audit') }
  await setup(withoutAudit)
  expect((await request(createApp(withoutAudit, runtime()), '/api/clients', 'POST', { name: 'Synthetic client' })).status).toBe(201)
  await outboxStatement(env.DB, event('plain'), '1=1', withoutAudit).run()
  expect((await env.DB.prepare('SELECT * FROM audit_outbox').all()).results).toHaveLength(2)
})
