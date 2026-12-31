import type { QueryLog } from '../../src/query/executor'

export type BackgroundOperation = 'poll-organization' | 'poll-capabilities' | 'poll-console-model' | 'scheduled-cron-tick' | 'queue-consume-event' | 'workflow-detail-poll' | 'cron-tick-pending' | 'queue-consume-pending'
export type Operation = 'list-first-page' | 'list-relation-labels' | 'list-filtered' | 'list-search' | 'list-total' | 'dashboard-count-by-status' | 'scheduled-relay-poll' | BackgroundOperation
/** Small and larger synthetic fixtures (job rows). */
export const SIZES = [100, 1000] as const
export type Size = (typeof SIZES)[number]

/** Capture the query log (rows_read summed across every statement of the operation). */
export async function measure(call: (writeLog: (log: QueryLog) => void) => Promise<unknown>): Promise<QueryLog> {
  let captured: QueryLog | undefined
  await call(log => { captured = log })
  if (!captured) throw new Error('operation produced no query log')
  return captured
}

// Measured rows_read per operation and fixture size (Workers test pool, local D1). CI re-measures the
// same fixture on every run; see docs/sdk/d1-rows-read.md.
export const BASELINE: Record<Operation, Record<Size, number>> = {
  'list-first-page': { 100: 21, 1000: 21 },
  'list-relation-labels': { 100: 113, 1000: 113 },
  'list-filtered': { 100: 61, 1000: 61 },
  'list-search': { 100: 100, 1000: 141 },
  'list-total': { 100: 121, 1000: 1021 },
  'dashboard-count-by-status': { 100: 106, 1000: 1006 },
  'scheduled-relay-poll': { 100: 2, 1000: 2 },
  // Background paths: SDK CI run 52888686919 (head 37a0a322).
  'poll-organization': { 100: 9, 1000: 9 },
  'poll-capabilities': { 100: 9, 1000: 9 },
  'poll-console-model': { 100: 9, 1000: 9 },
  'scheduled-cron-tick': { 100: 18, 1000: 18 },
  'queue-consume-event': { 100: 0, 1000: 0 },
  'workflow-detail-poll': { 100: 17, 1000: 17 },
  'cron-tick-pending': { 100: 91, 1000: 91 },
  'queue-consume-pending': { 100: 5, 1000: 5 },
}
/** Margin over the measurement: 20 %, at least 2 rows. Never raise it or a baseline to hide a regression:
 * inspect EXPLAIN QUERY PLAN first. */
export const budgetFor = (name: Operation, size: Size) => Math.max(BASELINE[name][size] + 2, Math.ceil(BASELINE[name][size] * 1.2))

export function assertWithinBudget(name: Operation, size: Size, log: QueryLog) {
  if (typeof log.rowsRead !== 'number') throw new Error(`${name}: D1 reported no rows_read; cannot verify budget`)
  const max = budgetFor(name, size)
  if (log.rowsRead > max) throw new Error(`${name} at ${size} rows exceeded rows-read budget: ${log.rowsRead} > ${max} (statements ${log.statementCount}, result rows ${log.resultRows})`)
}

/** Wrap a D1 binding and sum meta.rows_read and returned rows over every statement (run/all/first/batch) of a non-executeQuery path. */
export function countingDb(db: D1Database): { db: D1Database; read: () => { rowsRead: number; statements: number; resultRows: number } } {
  let rowsRead = 0; let statements = 0; let resultRows = 0
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  const add = (r: { meta?: { rows_read?: number }; results?: unknown[] }) => { statements++; rowsRead += r.meta?.rows_read ?? 0; resultRows += r.results?.length ?? 0 }
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => { const wrapped = new Proxy(stmt, { get(t, k) {
    if (k === 'bind') return (...a: unknown[]) => wrap(t.bind(...a))
    if (k === 'run' || k === 'all') return async () => { const r = await (t as any)[k](); add(r); return r }
    if (k === 'first') return async (col?: string) => { const r = await t.all(); add(r); const row = r.results[0] ?? null; return col ? (row as any)?.[col] ?? null : row }
    const v = (t as any)[k]; return typeof v === 'function' ? v.bind(t) : v
  } }); originals.set(wrapped, stmt); return wrapped }
  const proxy = new Proxy(db, { get(t, k) {
    if (k === 'prepare') return (q: string) => wrap(t.prepare(q))
    if (k === 'batch') return async (s: D1PreparedStatement[]) => { const r = await t.batch(s.map(x => originals.get(x) ?? x)); r.forEach(add); return r }
    const v = (t as any)[k]; return typeof v === 'function' ? v.bind(t) : v
  } })
  return { db: proxy, read: () => ({ rowsRead, statements, resultRows }) }
}
