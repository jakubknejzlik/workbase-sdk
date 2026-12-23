import type { QueryLog } from '../../src/query/executor'

export type Operation = 'list-first-page' | 'list-relation-labels' | 'list-filtered' | 'list-search' | 'list-total' | 'dashboard-count-by-status'
/** Small and larger synthetic fixtures (job rows). */
export const SIZES = [100, 1000] as const

/** Capture the query log (rows_read summed across every statement of the operation). */
export async function measure(call: (writeLog: (log: QueryLog) => void) => Promise<unknown>): Promise<QueryLog> {
  let captured: QueryLog | undefined
  await call(log => { captured = log })
  if (!captured) throw new Error('operation produced no query log')
  return captured
}

// Budgets are max rows_read per operation. `flat` operations (indexed, limit-bound) must not grow with
// table size: a constant ceiling that holds at every fixture size. `perRow` operations (substring search,
// exact totals) inherently read the filtered table once; they get `base + perRow * size`, which catches
// accidental multiples (N+1, double scans) but not a single scan. Initial values are conservative analytic
// ceilings; tighten them from the baseline table in docs/sdk/d1-rows-read.md. Never raise a number to hide
// a regression: inspect EXPLAIN QUERY PLAN first.
export const BUDGETS: Record<Operation, { flat: number } | { perRow: number; base: number }> = {
  'list-first-page': { flat: 150 },
  'list-relation-labels': { flat: 250 },
  'list-filtered': { flat: 150 },
  'list-search': { perRow: 3, base: 100 },
  'list-total': { perRow: 3, base: 150 },
  'dashboard-count-by-status': { perRow: 3, base: 100 },
}

export function assertWithinBudget(name: Operation, size: number, log: QueryLog) {
  if (typeof log.rowsRead !== 'number') throw new Error(`${name}: D1 reported no rows_read; cannot verify budget`)
  const b = BUDGETS[name]
  const max = 'flat' in b ? b.flat : b.base + b.perRow * size
  if (log.rowsRead > max) throw new Error(`${name} at ${size} rows exceeded rows-read budget: ${log.rowsRead} > ${max} (statements ${log.statementCount}, result rows ${log.resultRows})`)
}
