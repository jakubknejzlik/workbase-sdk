import { expect, it, vi } from 'vitest'
import { fetchListExport, ExportLimitError } from '../src/list-export'
import type { ReadQuery } from '../src/read'
const query: ReadQuery = { entity: 'worker', select: ['id', 'name'], labels: ['team_id'], limit: 10, offset: 10, includeTotal: true, where: { status: { eq: 'active' } }, search: { text: 'worker', fields: ['name'] }, view: 'active', rowAccess: 'invited', orderBy: [{ field: 'name', dir: 'asc' }] }
const signal = () => new AbortController().signal
it('pagination loops across pages, stops at total and preserves confirmed query operands', async () => {
  const request = vi.fn(async (q: ReadQuery) => ({ total: 205, next_cursor: null, data: Array.from({ length: Math.min(100, 205 - q.offset!) }, (_, i) => ({ id: String(q.offset! + i) })) }))
  const rows = await fetchListExport(query, request, 10_000, signal())
  expect(rows).toHaveLength(205)
  expect(rows.at(-1)).toEqual({ id: '204' })
  expect(request.mock.calls.map(([q]) => q.offset)).toEqual([0, 100, 200])
  for (const [q] of request.mock.calls) expect(q).toEqual({ ...query, cursor: undefined, offset: q.offset, limit: 100 })
})
it('total above maxOffset aborts without another page', async () => {
  const request = vi.fn(async () => ({ total: 101, data: [], next_cursor: null }))
  await expect(fetchListExport(query, request, 100, signal())).rejects.toBeInstanceOf(ExportLimitError)
  expect(request).toHaveBeenCalledOnce()
})
it('page error including query_too_expensive rejects all accumulated data', async () => {
  const request = vi.fn().mockResolvedValueOnce({ total: 101, data: Array.from({ length: 100 }, (_, id) => ({ id })), next_cursor: null }).mockRejectedValueOnce({ code: 'query_too_expensive' })
  await expect(fetchListExport(query, request, 1000, signal())).rejects.toEqual({ code: 'query_too_expensive' })
  expect(request).toHaveBeenCalledTimes(2)
})
it('empty total produces only a header and stops after one request', async () => {
  const request = vi.fn(async () => ({ total: 0, data: [], next_cursor: null }))
  expect(await fetchListExport(query, request, 1000, signal())).toEqual([])
  expect(request).toHaveBeenCalledOnce()
})
it.each([{ total: undefined, data: [] }, { total: 1, data: [] }, { total: 0, data: [{ id: 'extra' }] }])('invalid/incomplete page aborts instead of truncating: %j', async page => {
  await expect(fetchListExport(query, async () => ({ ...page, next_cursor: null }), 1000, signal())).rejects.toThrow()
})
it('aborted scope discards an outstanding response', async () => {
  const controller = new AbortController()
  const request = vi.fn(async () => { controller.abort(); return { total: 1, data: [{ id: 'old' }], next_cursor: null } })
  await expect(fetchListExport(query, request, 1000, controller.signal)).rejects.toThrow()
})

import { listCellText } from '../src/list-cell-value'
import { formatValue } from '../src/labels'
import type { Capabilities, Model } from '../src/read'
const model: Model = { instance: 'export', revision: 1, timeZone: 'UTC', limits: { root: 100, children: 20, relations: 4, exists: 4 }, entities: {
  worker: { fields: { id: { type: 'string' }, name: { type: 'string' }, status: { type: 'enum' }, enabled: { type: 'bool' }, due: { type: 'datetime' }, team: { type: 'ref', entity: 'team' }, amount: { type: 'int', ui: { signedBy: { field: 'status', negativeValue: 'inactive' } } } }, displayField: 'name', columns: ['name', 'status', 'enabled', 'due', 'team'], list: { columns: ['id', 'name', 'status', 'enabled', 'due', 'team', 'amount'].map(field => ({ field })) }, relations: {}, routes: { list: '', detail: '' } },
  team: { fields: { id: { type: 'string' }, name: { type: 'string' } }, displayField: 'name', columns: ['name'], relations: {}, routes: { list: '', detail: '' } },
} }
const caps: Capabilities = { revision: 1, entities: Object.fromEntries(Object.entries(model.entities).map(([key, entity]) => [key, { readable: Object.keys(entity.fields), writable: [], operations: ['read'] }])) }
const translate = (key: string) => ({ value_active: 'Aktivní', yes: 'Ano', no: 'Ne', unavailableRecord: 'Nedostupný', nullValue: '—' } as Record<string, string>)[key] ?? key
it('export text reuses enum, boolean, date and authorized relation cell presentation', () => {
  const row = { status: 'active', enabled: false, due: '2026-02-01T12:00:00Z', team: 'north', __labels: { team: { status: 'ok', entity: 'team', row: { id: 'north', name: 'North team' } } } }
  const text = (field: string) => listCellText(model, 'worker', caps, row, { field, cell: field === 'due' ? { kind: 'date' } : undefined }, 'cs', translate)
  expect(text('status')).toBe('Aktivní')
  expect(text('enabled')).toBe('Ne')
  expect(text('due')).toBe(formatValue(row.due, { type: 'datetime' }, 'cs', 'Ano', 'Ne', '—', 'UTC', 'date'))
  expect(text('team')).toBe('North team')
  const reduced = structuredClone(caps); reduced.entities.team.readable = ['id']
  expect(listCellText(model, 'worker', reduced, row, { field: 'team' }, 'cs', translate)).toBe('Nedostupný')
  reduced.entities.worker.readable = ['id']
  expect(listCellText(model, 'worker', reduced, row, { field: 'status' }, 'cs', translate)).toBeNull()
})
it('signed export text preserves explicit signs and the missing-sign cell fallback', () => {
  expect(listCellText(model, 'worker', caps, { amount: 1000, status: 'inactive' }, { field: 'amount' }, 'en', translate)).toBe('-1,000')
  expect(listCellText(model, 'worker', caps, { amount: 1000 }, { field: 'amount' }, 'en', translate)).toBe('1000')
})
