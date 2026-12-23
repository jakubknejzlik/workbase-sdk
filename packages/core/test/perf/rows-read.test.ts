import { beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import sample from '../fixtures/sample/config'
import { KernelRegistry } from '../../src/kernel/registry'
import { resolveActor, requireScope } from '../../src/authorization'
import type { Scope } from '../../src/types'
import { executeQuery, type QueryLog } from '../../src/query/executor'
import { setup, insertDomain, runtime } from '@workbasehq/test-support/helpers'
import { dispatchWebhooks } from '../../src/relay'
import { relayMetrics } from '../../src/ops'
import { SIZES, measure, assertWithinBudget, countingDb, type Operation } from './rows-read-budget'

// Rows-read regression guard. D1 bills `meta.rows_read` (rows scanned), not rows returned,
// so every operation is measured as the sum over all its statements. Run: `bun run test:perf`.
// Set WORKBASE_PERF_REPORT=1 to print the per-operation table (see docs/sdk/d1-rows-read.md).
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

const operations: Record<Operation, () => Promise<QueryLog>> = {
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
    const { rowsRead, statements } = read()
    return { rowsRead, statementCount: statements, resultRows: 0, errorCode: null } as QueryLog
  },
}

for (const size of SIZES) describe(`${size} rows`, () => {
  beforeEach(async () => { await seed(size) })
  it.each(Object.keys(operations) as Operation[])('%s stays within its rows-read budget', async name => {
    const log = await operations[name]()
    if (process.env.WORKBASE_PERF_REPORT) console.info(`perf ${JSON.stringify({ name, size, rowsRead: log.rowsRead, resultRows: log.resultRows, statements: log.statementCount })}`)
    expect(log.errorCode).toBeNull()
    assertWithinBudget(name, size, log)
  })
})

it('trips the budget on a deliberate regression (unindexed scan, constant result size)', async () => {
  await seed(SIZES[1])
  // Same visible result (20 rows) as the first page, but forced through an unindexed text sort-free scan.
  const scan = await run({ entity: 'jobs', select: ['id'], limit: 20, search: { text: 'zzz-no-match-but-scans', fields: ['title'] } })
  expect(scan.resultRows).toBe(0)
  expect(() => assertWithinBudget('list-first-page', SIZES[1], scan)).toThrow(/rows-read budget/)
  console.info(`perf-regression-tripped ${JSON.stringify({ name: 'unindexed-scan', rowsRead: scan.rowsRead, resultRows: scan.resultRows, budget: 'list-first-page' })}`)
})
it('trips the budget on repeated reads (statement multiplier, constant result size)', async () => {
  await seed(SIZES[0])
  const once = await operations['list-first-page']()
  const repeated: QueryLog = { ...once, rowsRead: (once.rowsRead ?? 0) * 10, statementCount: once.statementCount * 10 }
  expect(() => assertWithinBudget('list-first-page', SIZES[0], repeated)).toThrow(/rows-read budget/)
  console.info(`perf-regression-tripped ${JSON.stringify({ name: 'repeated-reads', rowsRead: repeated.rowsRead, statements: repeated.statementCount, budget: 'list-first-page' })}`)
})
it('fails closed when D1 reports no rows_read', () => {
  expect(() => assertWithinBudget('list-first-page', SIZES[0], { rowsRead: null } as QueryLog)).toThrow(/rows_read/)
})
it.each(['list-first-page', 'list-relation-labels', 'list-filtered', 'scheduled-relay-poll'] as const)('%s rows read do not grow with table size', async name => {
  const reads: number[] = []
  for (const size of SIZES) { await seed(size); reads.push((await operations[name]()).rowsRead ?? Infinity) }
  expect(reads[1], `rows_read ${reads.join(' -> ')}`).toBeLessThanOrEqual(reads[0] * 1.5 + 10)
})
