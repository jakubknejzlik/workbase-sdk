// @vitest-environment jsdom
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { grants } from './grants'
import { ConsoleProvider, PageView } from '../src/react'
import { entityCreatePage, entityDetailPage, entityEditPage, entityListPage } from '../src/index'
import type { Manifest } from '../src/check'
import type { ClientRequestInit, EntityMeta } from '../src/client'
const field = { required: false, readOnly: false, computed: false, userLink: false }
const entities: Record<string, EntityMeta> = {
  contact: { displayField: 'name', fields: { name: { ...field, type: 'string' }, company: { ...field, type: 'ref', ref: 'company', refDisplay: 'title' } } },
  company: { displayField: 'title', fields: { title: { ...field, type: 'string' } } },
}
const links = { list: { to: '/contacts', bind: {} }, detail: { to: '/contacts/$contactId', bind: { contactId: 'record.id' } }, edit: { to: '/contacts/$contactId/edit', bind: { contactId: 'record.id' } } }
const options = { title: 'contacts.title', layout: ['name', 'company'], recordParam: 'contactId' }
const page = (mode: 'list' | 'detail' | 'edit' | 'create') => ({ ...(mode === 'list' ? entityListPage('contact', { ...options, layout: ['company'] }) : mode === 'detail' ? entityDetailPage('contact', options) : mode === 'edit' ? entityEditPage('contact', options) : entityCreatePage('contact', options)), source: 'ui/contacts.ts', path: '/contacts', links })
const companyRoute = { ...entityDetailPage('company', { title: 'companies.title', recordParam: 'companyId', layout: ['title'] }), source: 'ui/company.ts', path: '/companies/$companyId', links: {} }
const ok = (id: string, title: string) => ({ status: 'ok', entity: 'company', display: 'title', row: { id, title } })
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const text: Record<string, string> = { 'sdk:unavailable': 'Unavailable', 'domain:field.contact.company': 'Company', 'domain:field.contact.name': 'Name' }
const t = (key: string) => text[key] ?? key
const navigate = vi.fn()
/** A synthetic API: one contact whose company label the caller decides. */
function api(company: string | null, label: object) {
  const calls: { url: string; method: string; body: any }[] = []
  const fetch = async (url: string, init: ClientRequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method: init.method!, body })
    const row = { id: 'c1', version: 1, name: 'Person', company, actions: {} }
    if (url === '/query' && body.entity === 'company') return json({ data: body.search ? [{ id: 'b', title: 'Beta' }] : [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }], next_cursor: null })
    if (url === '/query') return json({ data: [{ id: 'c1', __labels: { company: label } }], next_cursor: null })
    return json(init.method === 'GET' ? row : { ...row, version: 2, ...body })
  }
  return { calls, fetch }
}
function show(fetch: (url: string, init: ClientRequestInit) => Promise<Response>, mode: Parameters<typeof page>[0], caps = grants(entities), routes: Manifest['routes'] = [companyRoute as Manifest['routes'][number]]) {
  return render(h(ConsoleProvider, { caps, identity: { actorId: 'a', orgId: 'one' }, t, fetch }, h(PageView, { definition: page(mode), route: page(mode), routes, entities, params: { contactId: 'c1' }, search: {}, navigate })))
}
const picker = () => screen.findByRole('combobox', { name: 'Company' }) as Promise<HTMLElement & { value: string }>
const writes = (calls: ReturnType<typeof api>['calls']) => calls.filter(call => call.url.startsWith('/api/') && call.method !== 'GET').map(call => call.body)
afterEach(() => { cleanup(); vi.restoreAllMocks(); navigate.mockReset() })

test('a list of 25 rows gets its labels from the one list query', async () => {
  const fetch = vi.fn(async (_url: string, _init: ClientRequestInit) => json({ next_cursor: null, data: Array.from({ length: 25 }, (_, i) => ({ id: 'c' + i, version: 1, name: 'Person ' + i, company: i ? 'a' : null, __labels: { company: i ? ok('a', 'Alpha') : { status: 'unavailable' } } })) }))
  show(fetch, 'list')
  expect(await screen.findAllByText('Alpha')).toHaveLength(24)
  expect(screen.getAllByText('Unavailable')).toHaveLength(1)
  expect(screen.getAllByRole('listitem')).toHaveLength(25)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({ entity: 'contact', labels: ['company'], limit: 25 })
})
test('detail shows the label and links to a detail page the user may open', async () => {
  const { fetch } = api('a', ok('a', 'Alpha'))
  show(fetch, 'detail')
  fireEvent.click(await screen.findByRole('button', { name: 'Alpha' }))
  expect(navigate).toHaveBeenCalledWith('/companies/a')
})
test('detail shows plain text without a detail page or without permission to open it', async () => {
  show(api('a', ok('a', 'Alpha')).fetch, 'detail', grants(entities), [])
  expect((await screen.findByText('Alpha')).tagName).toBe('SPAN')
  cleanup()
  const caps = grants(entities); caps.entities.company.operations = []
  show(api('a', ok('a', 'Alpha')).fetch, 'detail', caps)
  expect((await screen.findByText('Alpha')).tagName).toBe('SPAN')
})
test('an unreadable reference is unavailable, never its identifier', async () => {
  show(api('secret-id', { status: 'unavailable' }).fetch, 'detail')
  expect(await screen.findByText('Unavailable')).toBeTruthy()
  expect(screen.queryByText(/secret-id/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Unavailable' })).toBeNull()
})
test('create searches on the server and selects with the keyboard', async () => {
  const { calls, fetch } = api(null, { status: 'empty' })
  show(fetch, 'create')
  const input = await picker()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New' } })
  fireEvent.focus(input)
  expect(await screen.findByRole('option', { name: 'Alpha' })).toBeTruthy()
  fireEvent.change(input, { target: { value: 'Bet' } })
  await waitFor(() => expect(calls.at(-1)!.body).toMatchObject({ entity: 'company', search: { text: 'Bet', fields: ['title'] } }))
  await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
  fireEvent.keyDown(input, { key: 'ArrowDown' }); fireEvent.keyDown(input, { key: 'Enter' })
  expect(input.value).toBe('Beta'); expect(input.getAttribute('aria-expanded')).toBe('false')
  expect(writes(calls)).toEqual([])
  fireEvent.click(screen.getByText('sdk:save'))
  await waitFor(() => expect(writes(calls)).toEqual([{ name: 'New', company: 'b' }]))
})
test('edit shows the saved label and clears an optional value', async () => {
  const { calls, fetch } = api('a', ok('a', 'Alpha'))
  show(fetch, 'edit')
  const input = await picker()
  await waitFor(() => expect(input.value).toBe('Alpha'))
  fireEvent.click(screen.getByRole('button', { name: 'sdk:clearValue: Company' }))
  expect(input.value).toBe('')
  fireEvent.click(screen.getByText('sdk:save'))
  await waitFor(() => expect(writes(calls)).toEqual([{ company: null }]))
})
test('an unrelated edit keeps a required reference the user may not read', async () => {
  const required = { ...entities, contact: { ...entities.contact, fields: { ...entities.contact.fields, company: { ...entities.contact.fields.company, required: true } } } }
  const { calls, fetch } = api(null, { status: 'unavailable' })
  render(h(ConsoleProvider, { caps: grants(required), identity: { actorId: 'a', orgId: 'one' }, t, fetch }, h(PageView, { definition: page('edit'), route: page('edit'), entities: required, params: { contactId: 'c1' }, search: {}, navigate })))
  const input = await picker()
  await waitFor(() => expect(input.value).toBe('Unavailable'))
  expect(screen.queryByRole('button', { name: 'sdk:clearValue: Company' })).toBeNull()
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })
  fireEvent.click(screen.getByText('sdk:save'))
  await waitFor(() => expect(writes(calls)).toEqual([{ name: 'Renamed' }]))
})
test('Escape closes the popup and Enter never submits the form from the picker', async () => {
  const { calls, fetch } = api(null, { status: 'empty' })
  show(fetch, 'create')
  const input = await picker()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(input.getAttribute('aria-expanded')).toBe('true')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input.getAttribute('aria-expanded')).toBe('false')
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
  expect(writes(calls)).toEqual([])
})
test('without permission to read the target there is no picker', async () => {
  const caps = grants(entities); caps.entities.company.operations = []
  const { calls, fetch } = api(null, { status: 'empty' })
  show(fetch, 'create', caps)
  expect(await screen.findByText('Unavailable')).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: 'Company' })).toBeNull()
  expect(calls).toEqual([])
})
