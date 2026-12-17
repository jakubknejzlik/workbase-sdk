import userEvent from '@testing-library/user-event'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DataTableExportButton } from '../src'
afterEach(cleanup)
const props = { labels: { export: 'Export', exporting: 'Exporting…', xlsx: 'XLSX', csv: 'CSV' }, scope: 'worker', onError: vi.fn(), exportColumns: [{ id: 'name', accessorKey: 'name', title: 'Name', type: 'string' as const }], getExportData: vi.fn(async () => []) }
it('B7 summary is non-interactive; all format and selection actions keep order and hidden download icons', async () => {
  render(<DataTableExportButton {...props} summary={{ title: 'Export current view', description: '73 records with current filters and sort, visible columns and full ID.' }} selection={{ count: 2, label: 'Export selection (2)', getData: vi.fn(async () => []) }} />)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Export' }))
  const header = screen.getByText('Export current view').closest('[data-list-export-summary]')!
  expect(header.textContent).toBe('Export current view73 records with current filters and sort, visible columns and full ID.')
  expect(header.getAttribute('role')).not.toBe('menuitem')
  expect(header.querySelector('button, [tabindex], a')).toBeNull()
  const items = screen.getAllByRole('menuitem')
  expect(items.map(item => item.textContent)).toEqual(['XLSX', 'CSV', 'Export selection (2) — CSV', 'Export selection (2) — XLSX'])
  for (const item of items) { expect(item.querySelectorAll('svg')).toHaveLength(1); expect(item.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true') }
  expect(props.getExportData).not.toHaveBeenCalled()
})
it('B7 without summary preserves the original two plain actions and no header', async () => {
  render(<DataTableExportButton {...props} />)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Export' }))
  expect(document.querySelector('[data-list-export-summary]')).toBeNull()
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['XLSX', 'CSV'])
  for (const item of screen.getAllByRole('menuitem')) expect(item.querySelector('svg')).toBeNull()
})
