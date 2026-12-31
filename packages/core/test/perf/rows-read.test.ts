import { beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import { z } from 'zod'
import sample from '../fixtures/sample/config'
import { KernelRegistry } from '../../src/kernel/registry'
import { resolveActor, requireScope } from '../../src/authorization'
import type { Scope } from '../../src/types'
import { executeQuery, type QueryLog } from '../../src/query/executor'
import { setup, insertDomain, runtime, request, json } from '@workbasehq/test-support/helpers'
import { makeEvent } from '../../src/audit-event'
import { defineAtomicOperation, executeAtomic } from '../../src/execution/atomic'
import { createApp } from '../../src/app'
import { consumeEvents } from '../../src/event-delivery'
import { createWorkflowRegistry, runWorkflows } from '../../src/workflow-runtime'
import { dispatchWebhooks, scheduledRelay } from '../../src/relay'
import { relayMetrics } from '../../src/ops'
import { SIZES, BASELINE, budgetFor, measure, assertWithinBudget, countingDb, type Operation, type BackgroundOperation } from './rows-read-budget'

// Rows-read regression guard. D1 bills `meta.rows_read` (rows scanned), not rows returned,
// so every operation is measured as the sum over all its statements. Run: `bun run test:perf`.
// Each measurement is printed as a `perf {...}` line for scripts/perf-report.ts (see docs/sdk/d1-rows-read.md).
const kernel = new KernelRegistry(sample)
let scope: Scope
const run = (input: object, db: D1Database = env.DB): Promise<QueryLog> => measure(writeLog => executeQuery(kernel, scope, db, 'synthetic-perf-secret-32-characters', input, { writeLog }))

async function seed(jobs: number) {
  await setup(sample); await insertDomain()
  scope = await requireScope(await resolveActor(new Request('http://localhost', { headers: { Authorization: 'Bearer synthetic-owner-a' } }), runtime(), kernel.config), 'org-a', kernel.config)
  await env.DB.prepare('DELETE FROM slots').run(); await env.DB.prepare('DELETE FROM jobs WHERE organization_id=?').bind('org-a').run()
  await env.DB.prepare('DELETE FROM clients WHERE organization_id=?').bind('org-a').run()
  const clients = Array.from({ length: 10 }, (_, i) => env.DB.prepare("INSERT INTO clients(id,organization_id,name,created_at,updated_at) VALUES (?,'org-a',?,datetime('now'),datetime('now'))").bind(`perf-client-${i}`, `Client ${i}`))
  await env.DB.batch(clients)
  // Delivered webhook history grows with usage; the scheduled poll must not scan it.
  await env.DB.prepare('DELETE FROM webhook_deliveries').run()
  const hist = Array.from({ length: jobs }, (_, i) => env.DB.prepare("INSERT INTO webhook_deliveries(event_id,organization_id,payload,state,next_attempt_at) VALUES (?,'org-a','{}','delivered','2020-01-01T00:00:00.000Z')").bind(`perf-evt-${i}`))
  for (let i = 0; i < hist.length; i += 50) await env.DB.batch(hist.slice(i, i + 50))
  const rows = Array.from({ length: jobs }, (_, i) => env.DB.prepare("INSERT INTO jobs(id,organization_id,title,client_id,priority,status,created_at,updated_at) VALUES (?,'org-a',?,?,?,?,datetime('now'),datetime('now'))")
    .bind(`perf-job-${String(i).padStart(6, '0')}`, i % 7 ? `Other ${i}` : `Match ${i}`, `perf-client-${i % 10}`, i % 3 ? 'low' : 'high', i % 5 ? 'draft' : 'done'))
  for (let i = 0; i < rows.length; i += 50) await env.DB.batch(rows.slice(i, i + 50))
}

const operations: Record<Exclude<Operation, BackgroundOperation>, () => Promise<QueryLog>> = {
  'list-first-page': () => run({ entity: 'jobs', select: ['id', 'title'], limit: 20 }),
  'list-relation-labels': () => run({ entity: 'jobs', select: ['id', 'title'], limit: 20, include: { client: { select: ['id', 'name'] } } }),
  'list-filtered': () => run({ entity: 'jobs', select: ['id'], limit: 20, where: { priority: { eq: 'high' } } }),
  'list-search': () => run({ entity: 'jobs', select: ['id'], limit: 20, search: { text: 'match', fields: ['title'] } }),
  'list-total': () => run({ entity: 'jobs', select: ['id'], limit: 20, includeTotal: true }),
  'dashboard-count-by-status': () => run({ entity: 'jobs', select: ['id'], limit: 1, includeTotal: true, where: { status: { eq: 'done' } } }),
  // Scheduled work: the only D1 reads outside request handlers are the */5 relay (dispatchWebhooks + relayMetrics).
  'scheduled-relay-poll': async () => {
    const { db, read } = countingDb(env.DB)
    await dispatchWebhooks({ ...runtime(), DB: db } as never); await relayMetrics({ ...runtime(), DB: db } as never)
    const { rowsRead, statements, resultRows } = read()
    return { rowsRead, statementCount: statements, resultRows, errorCode: null } as QueryLog
  },
}

// Remaining background D1 readers: console polls, the cron tick and the queue consumer. All must not grow with
// domain data and must stay within budget.

// Synthetic single-step workflow, so detail polls and pending cron work have a real run to read.
const perfCreate = defineAtomicOperation({
  name: 'clients/perf_create', permission: { entity: 'clients', operation: 'create' },
  input: z.object({ id: z.string() }),
  plan: (ctx, input) => ({
    rules: [{ name: 'create', statements: [{
      sql: 'INSERT INTO clients (id,organization_id,name,created_at,updated_at) VALUES (?,?,?,?,?)',
      bindings: [input.id, ctx.scope.organizationId, input.id, ctx.now, ctx.now], expectRows: 1,
    }] }],
    result: { status: 201, body: { id: input.id } },
    event: { entity: 'clients', entityId: input.id, operation: 'client.perf_created' },
  }),
})
const workflowConfig = { ...sample, commands: [...sample.commands, perfCreate.name] }
const definitions = createWorkflowRegistry([{ name: 'clients/perf', version: '1', input: z.object({}), steps: [{
  id: 'create', operation: perfCreate, sideEffect: false, policy: { maxAttempts: 2, backoffMs: 1000, timeoutMs: 3000, deadlineMs: 60000 },
  run: ({ context, runId }) => executeAtomic(perfCreate, { id: `${runId}:create` }, context),
}] }])
async function startRun() {
  const app = createApp(workflowConfig, runtime(), { workflows: definitions })
  const response = await request(app, '/workflows/clients/perf', 'POST', { idempotencyKey: 'perf-run' })
  expect(response.status).toBe(202)
  return (await json(response) as { id: string }).id
}
/** An audit event committed to the outbox but not yet delivered. */
async function pendingEvent() {
  const event = makeEvent(kernel.config, scope, 'booking.created', 'jobs', 'perf-job-000000')
  const row = { event_id: event.event_id, organization_id: event.organization_id, payload: JSON.stringify(event) }
  await env.DB.prepare('INSERT INTO audit_outbox (event_id,organization_id,payload,created_at) VALUES (?,?,?,?)').bind(row.event_id, row.organization_id, row.payload, '2020-01-01T00:00:00.000Z').run()
  return row
}
async function counted(call: (db: D1Database) => Promise<unknown>) {
  const { db, read } = countingDb(env.DB)
  await call(db)
  return read()
}
async function poll(path: string, config = sample, workflows?: typeof definitions) {
  const { db, read } = countingDb(env.DB)
  const app = createApp(config, { ...runtime(), DB: db }, { workflows })
  expect((await request(app, path)).status).toBe(200) // Warm per-isolate caches; polls repeat on a warm Worker.
  const before = read()
  expect((await request(app, path)).status).toBe(200)
  const after = read()
  return { rowsRead: after.rowsRead - before.rowsRead, statements: after.statements - before.statements, resultRows: after.resultRows - before.resultRows }
}
const background: Record<BackgroundOperation, () => Promise<{ rowsRead: number; statements: number; resultRows: number }>> = {
  'poll-organization': () => poll('/me?scope=organization'),
  'poll-capabilities': () => poll('/o/org-a/capabilities'),
  'poll-console-model': () => poll('/o/org-a/console-model'),
  'scheduled-cron-tick': () => counted(async db => {
    await runWorkflows({ ...runtime(), DB: db } as never, kernel.config, new Map())
    await scheduledRelay({ cron: '*/5 * * * *' }, { ...runtime(), DB: db } as never, { config: sample })
  }),
  'queue-consume-event': () => counted(async db => {
    let acked = 0
    const message = { body: { event_id: 'perf-missing', organization_id: 'org-a', payload: '{}' }, ack: () => { acked++ }, retry: () => {} }
    await consumeEvents({ messages: [message] } as never, { ...runtime(), DB: db } as never, sample)
    expect(acked).toBe(1)
  }),
  'workflow-detail-poll': async () => poll(`/workflows/${await startRun()}`, workflowConfig, definitions),
  // One due workflow run, one due webhook delivery and one undelivered audit event older than the sweep age.
  'cron-tick-pending': async () => {
    const id = await startRun()
    await pendingEvent()
    await env.DB.prepare("INSERT INTO webhook_deliveries(event_id,organization_id,payload,state,next_attempt_at) VALUES ('perf-pending','org-a','{}','pending','2020-01-01T00:00:00.000Z')").run()
    const result = await counted(db => scheduledRelay({ cron: '*/5 * * * *' },
      { ...runtime(), DB: db, WEBHOOK_URL: 'http://localhost/hook', WEBHOOK_SERVICE: { fetch: async () => new Response(null, { status: 204 }) } } as never,
      { config: workflowConfig, definitions }))
    // Fail if the tick skipped the work it is meant to measure.
    expect(await env.DB.prepare('SELECT status FROM workflow_runs WHERE id=?').bind(id).first('status')).toBe('completed')
    expect(await env.DB.prepare("SELECT state FROM webhook_deliveries WHERE event_id='perf-pending'").first('state')).toBe('delivered')
    return result
  },
  'queue-consume-pending': async () => {
    const row = await pendingEvent()
    let acked = 0
    const result = await counted(db => consumeEvents({ messages: [{ body: row, ack: () => { acked++ }, retry: () => {} }] } as never, { ...runtime(), DB: db } as never, sample))
    expect(acked).toBe(1)
    expect(await env.DB.prepare('SELECT delivered_at FROM audit_outbox WHERE event_id=?').bind(row.event_id).first('delivered_at')).toBeTruthy()
    return result
  },
}
const report = (name: string, size: number, rowsRead: number | null | undefined, resultRows: number, statements: number) =>
  console.info(`perf ${JSON.stringify({ name, size, rowsRead, resultRows, statements })}`)

for (const size of SIZES) describe(`${size} rows`, () => {
  beforeEach(async () => { await seed(size) })
  it.each(Object.keys(operations) as (keyof typeof operations)[])('%s stays within its rows-read budget', async name => {
    const log = await operations[name]()
    report(name, size, log.rowsRead, log.resultRows, log.statementCount)
    expect(log.errorCode).toBeNull()
    assertWithinBudget(name, size, log)
  })
})

it.each(Object.keys(background) as (keyof typeof background)[])('%s stays within its budget and does not grow with table size', async name => {
  const reads: number[] = []
  for (const size of SIZES) {
    await seed(size)
    const { rowsRead, statements, resultRows } = await background[name]()
    expect(statements).toBeGreaterThan(0)
    report(name, size, rowsRead, resultRows, statements)
    assertWithinBudget(name, size, { rowsRead, statementCount: statements, resultRows } as QueryLog)
    reads.push(rowsRead)
  }
  expect(reads[1], `rows_read ${reads.join(' -> ')}`).toBeLessThanOrEqual(reads[0] * 1.5 + 10)
})

it('counts returned rows across run, all, first and batch statements', async () => {
  const { db, read } = countingDb(env.DB)
  const two = () => db.prepare('SELECT 1 AS n UNION ALL SELECT 2')
  await two().run(); await two().all(); await two().first(); await db.batch([two(), two()])
  expect(read()).toMatchObject({ statements: 5, resultRows: 10 })
})

it('keeps every budget within a small margin of its measured baseline', () => {
  for (const name of Object.keys(BASELINE) as Operation[]) for (const size of SIZES) {
    const log = (rowsRead: number) => ({ rowsRead } as QueryLog)
    expect(() => assertWithinBudget(name, size, log(BASELINE[name][size]))).not.toThrow()
    expect(() => assertWithinBudget(name, size, log(budgetFor(name, size) + 1))).toThrow(/rows-read budget/)
  }
  expect(() => assertWithinBudget('list-first-page', 100, { rowsRead: 27 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('scheduled-relay-poll', 1000, { rowsRead: 5 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('poll-organization', 100, { rowsRead: 12 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('scheduled-cron-tick', 1000, { rowsRead: 23 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('queue-consume-event', 1000, { rowsRead: 3 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('workflow-detail-poll', 100, { rowsRead: 22 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('cron-tick-pending', 1000, { rowsRead: 111 } as QueryLog)).toThrow(/rows-read budget/)
  expect(() => assertWithinBudget('queue-consume-pending', 100, { rowsRead: 8 } as QueryLog)).toThrow(/rows-read budget/)
})

it('trips the budget on a deliberate regression (unindexed scan, constant result size)', async () => {
  await seed(SIZES[1])
  // An unindexed text search with no match: nothing visible, yet every row is scanned.
  const scan = await run({ entity: 'jobs', select: ['id'], limit: 20, search: { text: 'zzz-no-match-but-scans', fields: ['title'] } })
  expect(scan.resultRows).toBe(0)
  expect(() => assertWithinBudget('list-first-page', SIZES[1], scan)).toThrow(/rows-read budget/)
  console.info(`perf-regression-tripped ${JSON.stringify({ name: 'unindexed-scan', rowsRead: scan.rowsRead, resultRows: scan.resultRows, budget: 'list-first-page' })}`)
})
it('trips the budget on repeated reads (N+1-style, constant result size)', async () => {
  await seed(SIZES[0])
  // Execute the same page query again and again; only one page of the result stays visible.
  const logs: QueryLog[] = []
  for (let i = 0; i < 10; i++) logs.push(await operations['list-first-page']())
  const sum = (value: (log: QueryLog) => number) => logs.reduce((total, log) => total + value(log), 0)
  const repeated: QueryLog = { ...logs[0], rowsRead: sum(log => log.rowsRead ?? NaN), statementCount: sum(log => log.statementCount) }
  expect(repeated.resultRows).toBe(20)
  expect(() => assertWithinBudget('list-first-page', SIZES[0], repeated)).toThrow(/rows-read budget/)
  console.info(`perf-regression-tripped ${JSON.stringify({ name: 'repeated-reads', rowsRead: repeated.rowsRead, resultRows: repeated.resultRows, statements: repeated.statementCount, budget: 'list-first-page' })}`)
})
it('fails closed when D1 reports no rows_read', () => {
  expect(() => assertWithinBudget('list-first-page', SIZES[0], { rowsRead: null } as QueryLog)).toThrow(/rows_read/)
})
it.each(['list-first-page', 'list-relation-labels', 'list-filtered', 'scheduled-relay-poll'] as const)('%s rows read do not grow with table size', async name => {
  const reads: number[] = []
  for (const size of SIZES) { await seed(size); reads.push((await operations[name]()).rowsRead ?? Infinity) }
  expect(reads[1], `rows_read ${reads.join(' -> ')}`).toBeLessThanOrEqual(reads[0] * 1.5 + 10)
})
