import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { I18nextProvider } from 'react-i18next'
import { GeneratedReadPage } from '../../console-generated/src/screens'
import { validateListSearch } from '../../console-generated/src/list-model'
import type { Model, Capabilities, ReadQuery } from '../../console-generated/src/read'
import en from '../src/locales/en.json'
import cs from '../src/locales/cs.json'

const model: Model = { instance: 'selection-i18n', revision: 1, timeZone: 'Europe/Prague', limits: { root: 100, maxOffset: 40, children: 20, relations: 4, exists: 4 }, entities: {
  entries: { displayField: 'name', fields: { id: { type: 'string' }, name: { type: 'string' } }, columns: ['name'], relations: {}, routes: { list: '', detail: '' }, list: { pageSize: 10, columns: [{ field: 'name' }], export: true } },
} }
const caps: Capabilities = { revision: 1, entities: { entries: { readable: ['id', 'name'], writable: [], operations: ['read'] } } }
const locales = { en, cs } as const
let client: QueryClient
beforeEach(() => { const values = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) } }); vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); vi.spyOn(window, 'scrollTo').mockImplementation(() => {}) })
afterEach(() => { client?.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function mount(lng: 'en' | 'cs') {
  const { default: i18n } = await import('../src/i18n')
  await i18n.changeLanguage(lng)
  const request = vi.fn(async (query: ReadQuery) => ({ data: [{ id: 'row-a', name: 'Alpha' }, { id: 'row-b', name: 'Beta' }], next_cursor: null, offset: query.offset, limit: query.limit, total: 42 }))
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const root = createRootRoute(), route = createRoute({ getParentRoute: () => root, path: '/o/$orgId/e/$entity', validateSearch: validateListSearch, component: () => <GeneratedReadPage model={model} caps={caps} orgId="org" entity="entries" request={request} /> })
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/o/org/e/entries'] }) }); await router.load()
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider></I18nextProvider>)
  await screen.findByText('Alpha')
  return { user: userEvent.setup(), entity: i18n.t('entity_entries') as string }
}
const forbidden = (text: string) => {
  expect(text).not.toMatch(/⟦|⟧/)
  expect(text).not.toMatch(/\blist(Select|Selection|Selected|Clear|Export|Prepare|Review|Recipients|Message)[A-Za-z]*\b/)
  for (const humanized of ['List select', 'List selection', 'List selected', 'List clear', 'List export', 'List prepare', 'List review']) expect(text).not.toContain(humanized)
  expect(text).not.toContain('{{')
}

for (const lng of ['en', 'cs'] as const) it(`renders localized selection and export labels in ${lng}`, async () => {
  const t = locales[lng]
  const { user, entity } = await mount(lng)
  const page = screen.getByRole('checkbox', { name: t.listSelectPage })
  const rowA = screen.getByRole('checkbox', { name: t.listSelectRow.replace('{{id}}', 'row-a') })
  const rowB = screen.getByRole('checkbox', { name: t.listSelectRow.replace('{{id}}', 'row-b') })
  expect(page.getAttribute('aria-label')).toBe(t.listSelectPage)
  expect(rowA.getAttribute('aria-label')).toContain('row-a')
  expect(rowB.getAttribute('aria-label')).toContain('row-b')
  expect(rowA.getAttribute('aria-label')).not.toBe(rowB.getAttribute('aria-label'))
  expect(screen.getByText(t.listSelectPage, { selector: 'th *, th' })).toBeTruthy()
  await user.click(rowA)
  const region = await screen.findByRole('region', { name: t.listSelection })
  expect(within(region).getByText(t.listSelectedCount.replace('{{count}}', '1'))).toBeTruthy()
  expect(within(region).getByRole('button', { name: t.listSelectAll.replace('{{count}}', '42') })).toBeTruthy()
  expect(within(region).getByRole('button', { name: t.listClearSelection })).toBeTruthy()
  expect(within(region).getByRole('button', { name: t.listPrepareMessage })).toBeTruthy()
  forbidden(document.body.textContent ?? '')
  for (const el of document.querySelectorAll('[aria-label]')) forbidden(el.getAttribute('aria-label')!)
  await user.click(screen.getByRole('button', { name: t.listExport }))
  const dialog = await screen.findByRole('menu')
  expect(within(dialog).getByText(t.listExportTitle)).toBeTruthy()
  expect(within(dialog).getByText(t.listExportDescription_other.replace('{{count}}', '42').replace('{{entity}}', entity))).toBeTruthy()
  expect(within(dialog).getByRole('menuitem', { name: t.listExportCsv })).toBeTruthy()
  expect(within(dialog).getByRole('menuitem', { name: `${t.listExportSelection.replace('{{count}}', '1')} — ${t.listExportCsv}` })).toBeTruthy()
  expect(within(dialog).getByRole('menuitem', { name: t.listExportXlsx })).toBeTruthy()
  forbidden(dialog.textContent ?? '')
})
