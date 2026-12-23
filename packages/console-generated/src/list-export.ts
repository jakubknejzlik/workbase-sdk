import type { ReadQuery, Result } from './read'

export class ExportLimitError extends Error {}

/** All-or-nothing iteration through the confirmed, authorized list query. */
export async function fetchListExport(document: ReadQuery, request: (query: ReadQuery) => Promise<Result>, maxOffset: number, signal: AbortSignal) {
  const rows: Record<string, any>[] = []
  let total: number | undefined
  do {
    signal.throwIfAborted()
    const page = await request({ ...document, cursor: undefined, offset: rows.length, limit: 100, includeTotal: true })
    signal.throwIfAborted()
    if (!Number.isSafeInteger(page.total) || page.total! < 0) throw new Error('Missing export total')
    if (page.total! > maxOffset) throw new ExportLimitError()
    if (total !== undefined && total !== page.total) throw new Error('Export total changed')
    total = page.total!
    if (page.data.length > 100 || rows.length + page.data.length > total || !page.data.length && rows.length < total) throw new Error('Incomplete export page')
    rows.push(...page.data)
  } while (rows.length < total)
  return rows
}
