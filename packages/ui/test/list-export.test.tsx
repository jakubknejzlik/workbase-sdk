import userEvent from '@testing-library/user-event'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DataTableExportButton } from '../src/vendor/tiketo/components/data-table/DataTableExportButton'
import { getExportHeaders, getExportRows, guardFormula } from '../src/vendor/tiketo/components/data-table/export/exportUtils'
import { generateCsv } from '../src/vendor/tiketo/components/data-table/export/exportCsv'
import { computeColumnWidths, estimateTextWidth, generateXlsx } from '../src/vendor/tiketo/components/data-table/export/exportXlsx'
import * as utils from '../src/vendor/tiketo/components/data-table/export/exportUtils'
import { read, utils as xlsxUtils } from 'xlsx'
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const columns = [{ id: 'name', accessorKey: 'name', title: 'Name', type: 'string' as const }, { id: 'code', accessorKey: 'code', title: 'Code', type: 'string' as const, exportValue: (raw: unknown) => `code:${raw}` }, { id: '_actions', type: 'actions' as const }, { id: '_access' }, { id: 'other', type: 'actions' as const }]
it('column selection excludes actions/access and ignores visibility by default', () => {
  expect(getExportHeaders(columns, { code: false }, false)).toEqual(['Name', 'Code'])
  expect(getExportRows([{ name: 'Worker', code: 'A' }], columns, { code: false }, false)).toEqual([['Worker', 'code:A']])
  expect(getExportHeaders(columns, { code: false }, true)).toEqual(['Name'])
})
it('CSV escaping preserves BOM, CRLF, commas, quotes and multiline cells', () => {
  const download = vi.spyOn(utils, 'downloadFile').mockImplementation(() => {})
  generateCsv(['Name', 'Code'], [['a,b', 'a"b'], ['a\nb', 'a\rb'], [null, true]], 'data.csv')
  expect(download).toHaveBeenCalledWith('\uFEFFName,Code\r\n"a,b","a""b"\r\n"a\nb","a\rb"\r\n,true', 'data.csv', 'text/csv;charset=utf-8')
})
it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\ttext', '\rtext'])('formula injection prefix is guarded in CSV and XLSX: %j', async value => {
  expect(guardFormula(value)).toBe("'" + value)
  const download = vi.spyOn(utils, 'downloadFile').mockImplementation(() => {})
  generateCsv(['Name'], [[value]], 'data.csv')
  expect(String(download.mock.calls[0][0])).toContain("'" + value)
  await generateXlsx(['Name'], [[value]], 'data.xlsx')
  const workbook = read(download.mock.calls[1][0], { type: 'array' })
  expect(workbook.SheetNames).toEqual(['Data'])
  expect(xlsxUtils.sheet_to_json(workbook.Sheets.Data, { header: 1 })).toEqual([['Name'], ["'" + value]])
  expect(workbook.Sheets.Data.A2.f).toBeUndefined()
})
it('XLSX width calculation weights glyphs, includes headers and caps at 60', () => {
  expect(estimateTextWidth('WWW')).toBeGreaterThan(estimateTextWidth('iii'))
  expect(computeColumnWidths(['Long header', 'B'], [['x', 'W'.repeat(100)]])).toEqual([{ wch: Math.ceil(estimateTextWidth('Long header')) + 2 }, { wch: 60 }])
})
const props = { labels: { export: 'Export', exporting: 'Exporting…', xlsx: 'XLSX', csv: 'CSV' }, scope: 'worker', onError: vi.fn() }
it('opt-in false supplies no export callback and renders no button', () => {
  render(<DataTableExportButton {...props} />)
  expect(screen.queryByRole('button')).toBeNull()
})
it('page error reports failure and never downloads a partial file', async () => {
  const download = vi.spyOn(utils, 'downloadFile').mockImplementation(() => {})
  const onError = vi.fn()
  render(<DataTableExportButton {...props} onError={onError} exportColumns={columns} getExportData={async () => { throw new Error('page failed') }} />)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Export' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV' }))
  await waitFor(() => expect(onError).toHaveBeenCalledOnce())
  expect(download).not.toHaveBeenCalled()
})
it('scope replacement aborts in-flight export before download', async () => {
  const download = vi.spyOn(utils, 'downloadFile').mockImplementation(() => {})
  let finish!: (rows: Record<string, unknown>[]) => void
  const getExportData = () => new Promise<Record<string, unknown>[]>(resolve => { finish = resolve })
  const view = render(<DataTableExportButton {...props} exportColumns={columns} getExportData={getExportData} />)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Export' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'CSV' }))
  view.rerender(<DataTableExportButton {...props} scope="changed" exportColumns={columns} getExportData={getExportData} />)
  finish([{ name: 'Worker' }])
  await waitFor(() => expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false))
  expect(download).not.toHaveBeenCalled()
})
it('formula guard preserves numeric negative values and ordinary literal strings', () => {
  expect(guardFormula(-12)).toBe(-12)
  expect(guardFormula('Worker 001')).toBe('Worker 001')
  expect(guardFormula(null)).toBeNull()
})
it('download cleanup is deferred so the browser retains the filename', () => {
  vi.useFakeTimers()
  const create = vi.fn(() => 'blob:synthetic'), revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke })
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  try {
    utils.downloadFile('Name\r\nWorker', 'worker-2026-01-15.csv', 'text/csv')
    const anchor = document.querySelector('a[download="worker-2026-01-15.csv"]')
    expect(anchor).not.toBeNull()
    expect(click).toHaveBeenCalledOnce()
    expect(revoke).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(document.body.contains(anchor)).toBe(false)
    expect(revoke).toHaveBeenCalledWith('blob:synthetic')
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})
