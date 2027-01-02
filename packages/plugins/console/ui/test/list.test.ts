// @vitest-environment jsdom
import { createElement as h } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { grants } from './grants'
import { ConsoleProvider, PageView, RouteView } from '../src/react'
import { entityDetailPage, entityListPage, param, parseSearch, related } from '../src/index'
import { listKeys, listState } from '../src/list-state'
import { createClient, type ClientRequestInit } from '../src/client'
import type { Manifest } from '../src/check'

const field = { required: false, readOnly: false, computed: false, userLink: false }
const entities: Manifest['entities'] = {
  probe: { displayField: 'name', fields: { name: { ...field, type: 'text' }, seats: { ...field, type: 'int' }, owner: { ...field, type: 'ref', ref: 'team', refDisplay: 'name' }, secret: { ...field, type: 'text' }, team: { ...field, type: 'ref', ref: 'team', refDisplay: 'name' } } },
  team: { displayField: 'name', fields: { name: { ...field, type: 'text' } } },
}
const links = { list: { to: '/items', bind: {} }, detail: { to: '/items/$itemId', bind: { itemId: 'record.id' } } }
const listed = { ...entityListPage('probe', { title: 'probe.list', layout: [{ kind: 'section', children: ['name', 'seats'] }, 'owner', 'seats'] }), source: 'ui/items.ts', path: '/items', links }
const detailed = { ...entityDetailPage('probe', { title: 'probe.detail', recordParam: 'itemId', layout: ['name'] }), source: 'ui/item.ts', path: '/items/$itemId', links }
const routes = [listed, detailed]
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
type Body = { entity: string; orderBy: { field: string; dir: string; label?: boolean }[]; search?: { text: string }; offset?: number; limit: number; includeTotal?: boolean }
function server(total = 60) {
  const bodies: Body[] = []
  const fetch = vi.fn(async (url: string, init: ClientRequestInit) => {
    if (!url.endsWith('/query')) return json({ id: 'r1', version: 1, name: 'Row one', actions: {} })
    const body = JSON.parse(String(init.body)) as Body
    bodies.push(body)
    const offset = body.offset ?? 0
    const data = offset < total ? [{ id: 'r' + (offset + 1), version: 1, name: 'Row ' + (offset ? offset + 1 : 'one'), seats: 1234, owner: null }] : []
    return json({ data, next_cursor: null, ...(body.includeTotal ? { total } : {}) })
  })
  return { bodies, fetch }
}
const t = (key: string) => key
const provide = (fetch: ReturnType<typeof server>['fetch'], children: ReturnType<typeof h>) => h(ConsoleProvider, { caps: grants(entities), identity: { actorId: 'a', orgId: 'o' }, t, fetch }, children)

function mount(url: string, fetch: ReturnType<typeof server>['fetch']) {
  const root = createRootRoute({ component: () => h(Outlet) })
  const tree = root.addChildren(routes.map(definition => {
    const route = createRoute({ getParentRoute: () => root, path: definition.path, validateSearch: (search: Record<string, unknown>) => parseSearch(definition, search),
      component: () => h(RouteView, { definition, route: definition, routes, entities, params: route.useParams() as Record<string, string>, search: route.useSearch() as Record<string, string> }) })
    return route
  }))
  const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [url] }) })
  render(provide(fetch, h(RouterProvider, { router: router as never })))
  return router
}
const wide = (matches: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: !matches, addEventListener() {}, removeEventListener() {} }))
beforeEach(() => { wide(true); vi.stubGlobal('scrollTo', () => {}) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const headers = () => screen.getAllByRole('columnheader').map(node => (node as unknown as { textContent: string }).textContent)
const header = (name: string) => screen.getByRole('columnheader', { name: new RegExp(name) }) as unknown as { getAttribute(name: string): string | null }
const value = (element: unknown) => (element as { value: string }).value
const sortButton = (index: number) => within(screen.getAllByRole('columnheader')[index]).getByRole('button')

test('a wide list is one table: the display field first, each caption once and numbers at the end', async () => {
  const { bodies, fetch } = server()
  mount('/items', fetch)
  await screen.findByRole('button', { name: 'Row one' })
  expect(headers()).toEqual(['domain:field.probe.name', 'domain:field.probe.seats', 'domain:field.probe.owner'])
  expect(screen.getAllByText('domain:field.probe.seats')).toHaveLength(1)
  expect(screen.queryByRole('list')).toBeNull()
  expect((screen.getByText('1,234') as unknown as { closest(selector: string): { getAttribute(name: string): string } }).closest('td').getAttribute('data-align')).toBe('right')
  expect(screen.getByText('—')).toBeTruthy()
  expect(header('name').getAttribute('aria-sort')).toBe('ascending')
  expect(screen.queryByRole('combobox', { name: 'sdk:sort' })).toBeNull()
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({ limit: 25, includeTotal: true, orderBy: [{ field: 'name', dir: 'asc' }] })
  expect(bodies[0]).not.toHaveProperty('offset')
})

test('a header sorts ascending, descending and back to the default, kept in the URL', async () => {
  const { bodies, fetch } = server()
  const router = mount('/items', fetch)
  await screen.findByRole('button', { name: 'Row one' })
  fireEvent.click(sortButton(1))
  await waitFor(() => expect(header('seats').getAttribute('aria-sort')).toBe('ascending'))
  expect(router.state.location.search).toEqual({ sort: 'seats' })
  expect(header('name').getAttribute('aria-sort')).toBeNull()
  fireEvent.click(sortButton(1))
  await waitFor(() => expect(header('seats').getAttribute('aria-sort')).toBe('descending'))
  expect(router.state.location.search).toEqual({ sort: 'seats', dir: 'desc' })
  await waitFor(() => expect(bodies.at(-1)!.orderBy).toEqual([{ field: 'seats', dir: 'desc' }]))
  fireEvent.click(sortButton(1))
  await waitFor(() => expect(router.state.location.search).toEqual({}))
  expect(header('name').getAttribute('aria-sort')).toBe('ascending')
  // A reference column is ordered by what it shows.
  fireEvent.click(sortButton(2))
  await waitFor(() => expect(bodies.at(-1)!.orderBy).toEqual([{ field: 'owner', dir: 'asc', label: true }]))
})

test('a copied URL restores search, sort, direction and page', async () => {
  const { bodies, fetch } = server()
  mount('/items?search=12&sort=seats&dir=desc&page=2&size=10', fetch)
  await screen.findByRole('button', { name: 'Row 11' })
  expect(value(screen.getByRole('searchbox'))).toBe('12')
  expect(header('seats').getAttribute('aria-sort')).toBe('descending')
  expect(bodies[0]).toMatchObject({ search: { text: '12' }, orderBy: [{ field: 'seats', dir: 'desc' }], limit: 10, offset: 10 })
  expect((screen.getByRole('status') as unknown as { textContent: string }).textContent).toBe('sdk:listRange')
  expect(screen.getByRole('button', { name: '2' }).getAttribute('aria-current')).toBe('page')
})

test('invalid URL values read as the default without an error', async () => {
  const { bodies, fetch } = server()
  mount('/items?sort=secret&dir=sideways&page=-3&size=7&search=%5B1%5D', fetch)
  await screen.findByRole('button', { name: 'Row one' })
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({ orderBy: [{ field: 'name', dir: 'asc' }], limit: 25 })
  expect(bodies[0]).not.toHaveProperty('search')
  expect(bodies[0]).not.toHaveProperty('offset')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a page past the end of the result reads as the first one', async () => {
  const { fetch } = server(3)
  const router = mount('/items?page=9', fetch)
  await screen.findByRole('button', { name: 'Row one' })
  expect(router.state.location.search).toEqual({})
})

test('the search box commits after a pause and returns to the first page', async () => {
  const { bodies, fetch } = server()
  const router = mount('/items?page=2', fetch)
  await screen.findByRole('button', { name: 'Row 26' })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ab' } })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'abc' } })
  await waitFor(() => expect(router.state.location.search).toEqual({ search: 'abc' }), { timeout: 2000 })
  await screen.findByRole('button', { name: 'Row one' })
  expect(bodies.map(body => body.search?.text)).toEqual([undefined, 'abc'])
  await act(async () => { router.history.replace('/items?search=zz'); await router.load() })
  await waitFor(() => expect(value(screen.getByRole('searchbox'))).toBe('zz'))
})

test('Back from a detail returns to the same list', async () => {
  const { fetch } = server()
  const router = mount('/items?sort=seats&dir=desc&page=2', fetch)
  fireEvent.click(await screen.findByRole('button', { name: 'Row 26' }))
  await screen.findByRole('heading', { name: 'ui:probe.detail' })
  expect(router.state.location.search).toEqual({})
  fireEvent.click(screen.getByRole('button', { name: 'sdk:back' }))
  await screen.findByRole('button', { name: 'Row 26' })
  expect(router.state.location.search).toEqual({ sort: 'seats', dir: 'desc', page: 2 })
  expect(header('seats').getAttribute('aria-sort')).toBe('descending')
})

test('a narrow list keeps captioned rows and a sort select with the columns of the list', async () => {
  wide(false)
  const { fetch } = server()
  mount('/items?sort=seats', fetch)
  await screen.findByRole('list')
  expect(screen.queryByRole('table')).toBeNull()
  const options = within(screen.getByRole('combobox', { name: 'sdk:sort' })).getAllByRole('option')
  expect(options.map(node => value(node))).toEqual(['name', 'seats', 'owner'])
  expect(value(screen.getByRole('combobox', { name: 'sdk:sort' }))).toBe('seats')
  expect(within(screen.getByRole('listitem')).getByText('domain:field.probe.seats')).toBeTruthy()
})

test('the related card shows the same table without sorting', async () => {
  const { fetch } = server()
  const definition = { ...entityDetailPage('probe', { title: 'probe.detail', recordParam: 'itemId', layout: [related('probe', 'team', ['seats'], 'probe.list')] }), source: 'ui/item.ts', path: '/items/$itemId', links }
  render(provide(fetch, h(PageView, { definition, route: definition, entities, params: { itemId: 'r1' }, search: {}, navigate() {} })))
  const card = await screen.findByRole('region', { name: 'ui:probe.list' })
  await waitFor(() => expect(within(card).getAllByRole('columnheader')).toHaveLength(2))
  const found = card as unknown as { querySelector(selector: string): unknown }
  expect(found.querySelector('th[aria-sort]')).toBeNull()
  expect(found.querySelector('th button')).toBeNull()
})

test('list settings read leniently and never take over a declared parameter', () => {
  expect(listState({ search: 'x'.repeat(3000), sort: 'a', dir: 'desc', page: 2, size: '50' }, ['a'])).toMatchObject({ sort: 'a', dir: 'desc', page: 2, size: 50, search: 'x'.repeat(2000) })
  expect(listState({ search: {}, sort: 'b', dir: 1, page: '1.5', size: 1000 }, ['a'])).toEqual({ search: '', sort: undefined, dir: 'asc', page: 1, size: 25 })
  // Past the server's largest offset.
  expect(listState({ page: 402 }, []).page).toBe(1)
  const bound = { mode: 'list' as const, params: {}, search: { q: param.string({ default: '' }), sort: param.string({ default: 'x' }) }, data: { records: { kind: 'list' as const, entity: 'probe', bind: { search: { kind: 'param' as const, name: 'q' } } } } }
  expect(listKeys(bound)).toMatchObject({ search: 'q', sort: 'list_sort', dir: 'dir' })
  expect(parseSearch(bound, { q: 12, list_sort: 'a', dir: 'desc' })).toEqual({ q: '12', sort: 'x', list_sort: 'a', dir: 'desc' })
  expect(() => parseSearch(bound, { other: 'a' })).toThrow('Unexpected params')
  expect(() => parseSearch({ ...bound, mode: 'detail' }, { dir: 'desc' })).toThrow('Unexpected params')
})

test('a later page is read by offset, and without a total the list starts over with a cursor', async () => {
  const bodies: Body[] = []
  const client = createClient({ baseURL: '', orgId: 'o', actorId: 'a', fetch: async (_url, init) => {
    const body = JSON.parse(String(init.body)) as Body
    bodies.push(body)
    return body.includeTotal ? json({ error: 'query_too_expensive' }, 400) : json({ data: [], next_cursor: 'more' })
  } })
  await client.list('probe', entities.probe).load({ page: 3, limit: 10 }, new AbortController().signal)
  expect(bodies[0]).toMatchObject({ offset: 20, limit: 10, includeTotal: true })
  expect(bodies[1]).not.toHaveProperty('offset')
  expect(bodies[1]).not.toHaveProperty('includeTotal')
  await expect(client.list('probe', entities.probe).load({ page: 0 }, new AbortController().signal)).rejects.toMatchObject({ code: 'manifest_error' })
})
