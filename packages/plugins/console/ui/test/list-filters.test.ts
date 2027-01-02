// @vitest-environment jsdom
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { grants } from './grants'
import { ConsoleProvider, RouteView } from '../src/react'
import { entityDetailPage, entityListPage, parseSearch } from '../src/index'
import { listKeys } from '../src/list-state'
import { parseFilters, periodRange, filterWhere, viewWhere, combineWhere } from '../src/list-filters'
import type { ClientRequestInit } from '../src/client'
import type { Manifest } from '../src/check'
import type { Capabilities } from '../src/gate'

const field = { required: false, readOnly: false, computed: false, userLink: false }
const entities: Manifest['entities'] = {
  users: { displayField: 'name', fields: { name: { ...field, type: 'string' } } },
  person: { displayField: 'name', fields: { name: { ...field, type: 'string' }, user: { ...field, type: 'ref', ref: 'users', userLink: true } } },
  task: { displayField: 'title', fields: { title: { ...field, type: 'string' }, status: { ...field, type: 'enum', values: ['open', 'done'] },
    owner: { ...field, type: 'ref', ref: 'person', refDisplay: 'name' }, done: { ...field, type: 'bool' }, due: { ...field, type: 'datetime' }, estimate: { ...field, type: 'int' } } },
}
const configured = entityListPage('task', { title: 'tasks.list', layout: ['status', 'estimate'], filters: ['status', 'owner', 'done', 'due', 'estimate'], views: [
  { id: 'open', title: 'tasks.open', where: { status: { in: ['open'] } }, sort: { key: 'due', direction: 'desc' }, default: true },
  { id: 'mine', title: 'tasks.mine', where: { owner: { me: true }, due: { period: 'this_month' } } },
] })
const links = { list: { to: '/tasks', bind: {} }, detail: { to: '/tasks/$taskId', bind: { taskId: 'record.id' } } }
const detail = { ...entityDetailPage('task', { title: 'tasks.detail', recordParam: 'taskId', layout: ['title'] }), source: 'ui/task.ts', path: '/tasks/$taskId', links }
type Body = { entity: string; where?: unknown; orderBy?: { field: string; dir: string }[]; includeTotal?: boolean; search?: { text: string } }
function server() {
  const bodies: Body[] = []
  const fetch = vi.fn(async (url: string, init: ClientRequestInit) => {
    if (!url.endsWith('/query')) return new Response(JSON.stringify({ id: 'task-1', version: 1, title: 'Task one', actions: {} }))
    const body = JSON.parse(String(init.body)) as Body
    bodies.push(body)
    if (body.entity === 'person') {
      const linked = JSON.stringify(body.where) === JSON.stringify({ user: { eq: 'account-a' } })
      return new Response(JSON.stringify({ data: linked ? [{ id: 'person-a' }] : [{ id: 'person-b', name: 'Person B' }], next_cursor: null }))
    }
    const empty = JSON.stringify(body.where ?? {}).includes('999')
    return new Response(JSON.stringify({ data: empty ? [] : [{ id: 'task-1', version: 1, title: 'Task one', status: 'open' }], next_cursor: null, total: empty ? 0 : 1 }))
  })
  return { bodies, fetch, list: () => bodies.filter(body => body.entity === 'task') }
}
const t = (key: string, options?: Record<string, unknown>) => options?.field ? `${key} ${options.field}` : key
function mount(url: string, fetch: ReturnType<typeof server>['fetch'], page = configured, caps: Capabilities = grants(entities)) {
  const listed = { ...page, source: 'ui/tasks.ts', path: '/tasks', links }, routes = [listed, detail]
  const root = createRootRoute({ component: () => h(Outlet) })
  const tree = root.addChildren(routes.map(definition => {
    const route = createRoute({ getParentRoute: () => root, path: definition.path, validateSearch: (search: Record<string, unknown>) => parseSearch(definition, search),
      component: () => h(RouteView, { definition, route: definition, routes, entities, params: route.useParams() as Record<string, string>, search: {} }) })
    return route
  }))
  const router = createRouter({ routeTree: tree, history: createMemoryHistory({ initialEntries: [url] }) })
  render(h(ConsoleProvider, { caps, identity: { actorId: 'account-a', orgId: 'o' }, t, fetch }, h(RouterProvider, { router: router as never })))
  return router
}
const now = new Date(2027, 3, 1, 0, 30)
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); vi.stubGlobal('scrollTo', () => {}) })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const attribute = (element: unknown, name: string) => (element as { getAttribute(name: string): string | null }).getAttribute(name)
const views = () => within(screen.getByRole('group', { name: 'sdk:listViews' })).getAllByRole('button')
const month = { gte: new Date(2027, 3, 1).toISOString(), lt: new Date(2027, 4, 1).toISOString() }

test('the default view filters and orders the list; views switch and keep the search', async () => {
  const { fetch, list } = server()
  const router = mount('/tasks?search=Task', fetch)
  await screen.findByRole('button', { name: 'Task one' })
  expect(views().map(button => [(button as unknown as { textContent: string }).textContent, attribute(button, 'aria-pressed')])).toEqual([['sdk:listAllRecords', 'false'], ['ui:tasks.open', 'true'], ['ui:tasks.mine', 'false']])
  expect(list().at(-1)).toMatchObject({ where: { status: { in: ['open'] } }, orderBy: [{ field: 'due', dir: 'desc' }], includeTotal: true, search: { text: 'Task' } })
  click('ui:tasks.mine')
  await waitFor(() => expect(list().at(-1)!.where).toEqual({ owner: { in: ['person-a'] }, due: month }))
  expect(router.state.location.search).toEqual({ search: 'Task', view: 'mine' })
  expect(list().at(-1)!.orderBy).toEqual([{ field: 'title', dir: 'asc' }])
  click('sdk:listAllRecords')
  await waitFor(() => expect(list().at(-1)).not.toHaveProperty('where'))
  expect(router.state.location.search).toEqual({ search: 'Task', view: 'all' })
})

test('a me view never shows the unfiltered rows while it waits for the linked record', async () => {
  const { fetch, list } = server()
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  mount('/tasks?view=all', vi.fn(async (url: string, init: ClientRequestInit) => {
    if (url.endsWith('/query') && JSON.parse(String(init.body)).entity === 'person') await held
    return fetch(url, init)
  }))
  await screen.findByRole('button', { name: 'Task one' })
  click('ui:tasks.mine')
  await screen.findByText('sdk:loading')
  expect(screen.queryByRole('button', { name: 'Task one' })).toBeNull()
  release()
  await screen.findByRole('button', { name: 'Task one' })
  expect(list().at(-1)!.where).toEqual({ owner: { in: ['person-a'] }, due: month })
})

test('the panel applies a draft, combines it with the view and keeps it in the URL; chips remove it', async () => {
  const { fetch, list } = server()
  const router = mount('/tasks', fetch)
  await screen.findByRole('button', { name: 'Task one' })
  click('sdk:listFilters')
  fireEvent.change(screen.getByLabelText('domain:field.task.estimate: sdk:listMin'), { target: { value: '7' } })
  const before = list().length
  fireEvent.keyDown(screen.getByRole('form', { name: 'sdk:listFilters' }), { key: 'Escape' })
  expect(screen.queryByRole('form', { name: 'sdk:listFilters' })).toBeNull()
  expect(list()).toHaveLength(before)
  click('sdk:listFilters')
  fireEvent.click(screen.getByRole('checkbox', { name: 'domain:enum.task.status.done' }))
  const picker = screen.getByRole('combobox', { name: 'domain:field.task.owner' })
  fireEvent.focus(picker)
  fireEvent.click(await screen.findByRole('option', { name: 'Person B' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'domain:field.task.done' }), { target: { value: 'false' } })
  fireEvent.change(screen.getByLabelText('domain:field.task.due: sdk:listTo'), { target: { value: '2027-04-30' } })
  fireEvent.change(screen.getByLabelText('domain:field.task.estimate: sdk:listMax'), { target: { value: '8' } })
  click('sdk:listFilterApply')
  const chosen = { status: { in: ['done'] }, owner: { eq: 'person-b' }, done: { eq: false }, due: { lt: new Date(2027, 4, 1).toISOString() }, estimate: { lte: 8 } }
  await waitFor(() => expect(list().at(-1)!.where).toEqual({ and: [{ status: { in: ['open'] } }, chosen] }))
  expect(JSON.parse((router.state.location.search as { filters: string }).filters)).toEqual({ status: ['done'], owner: 'person-b', done: false, due: { to: '2027-04-30' }, estimate: { max: 8 } })
  const chips = () => within(screen.getByRole('group', { name: 'sdk:listActiveFilters' }))
  expect(await chips().findByText('domain:field.task.owner: Person B')).toBeTruthy()
  fireEvent.click(chips().getByRole('button', { name: 'sdk:listRemoveFilter domain:field.task.owner' }))
  await waitFor(() => expect(JSON.stringify(list().at(-1)!.where)).not.toContain('person-b'))
  fireEvent.click(chips().getByRole('button', { name: 'sdk:listClearFilters' }))
  // The view alone was already asked for, so the client answers it from its cache.
  await waitFor(() => expect(screen.queryByRole('group', { name: 'sdk:listActiveFilters' })).toBeNull())
  expect(router.state.location.search).toEqual({})
})

test('a URL restores view, filters and sort; Back from a record keeps them', async () => {
  const { fetch, list } = server()
  const filters = JSON.stringify({ estimate: { min: 2 } })
  const router = mount('/tasks?view=all&sort=estimate&dir=desc&filters=' + encodeURIComponent(JSON.stringify(filters)), fetch)
  fireEvent.click(await screen.findByRole('button', { name: 'Task one' }))
  expect(list().at(-1)).toMatchObject({ where: { estimate: { gte: 2 } }, orderBy: [{ field: 'estimate', dir: 'desc' }] })
  click(await screen.findByRole('button', { name: 'sdk:back' }).then(() => 'sdk:back'))
  await screen.findByRole('group', { name: 'sdk:listActiveFilters' })
  expect(router.state.location.search).toEqual({ view: 'all', sort: 'estimate', dir: 'desc', filters })
})

test('a descending view sort can be turned around by its column header', async () => {
  const { fetch, list } = server()
  const router = mount('/tasks', fetch, entityListPage('task', { title: 'tasks.list', layout: ['due'], views: [{ id: 'late', title: 'tasks.late', sort: { key: 'due', direction: 'desc' }, default: true }] }))
  await screen.findByRole('button', { name: 'Task one' })
  const sort = () => fireEvent.click(within(screen.getAllByRole('columnheader')[1]).getByRole('button'))
  sort()
  await waitFor(() => expect(list().at(-1)!.orderBy).toEqual([{ field: 'due', dir: 'asc' }]))
  expect(router.state.location.search).toEqual({ sort: 'due' })
  sort()
  await waitFor(() => expect(router.state.location.search).toEqual({ sort: 'due', dir: 'desc' }))
  expect(attribute(screen.getAllByRole('columnheader')[1], 'aria-sort')).toBe('descending')
})

test('filters that match nothing offer to clear them', async () => {
  const { fetch } = server()
  const router = mount('/tasks?filters=' + encodeURIComponent(JSON.stringify(JSON.stringify({ estimate: { min: 999 } }))), fetch)
  await screen.findByText('sdk:empty')
  const empty = (globalThis as unknown as { document: { querySelector(selector: string): never } }).document.querySelector('.wb-filter-empty')
  fireEvent.click(within(empty).getByRole('button', { name: 'sdk:listClearFilters' }))
  await screen.findByRole('button', { name: 'Task one' })
  expect(router.state.location.search).toEqual({})
})

test('a filter field or view the user may not read is absent and its URL value is ignored', async () => {
  const { fetch, list } = server()
  const caps = grants(entities)
  caps.entities.task.readable = caps.entities.task.readable!.filter(name => name !== 'estimate')
  caps.entities.users.operations = []
  mount('/tasks?view=mine&filters=' + encodeURIComponent(JSON.stringify(JSON.stringify({ estimate: { min: 2 } }))), fetch, configured, caps)
  await screen.findByRole('button', { name: 'Task one' })
  expect(views()).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'ui:tasks.mine' })).toBeNull()
  expect(screen.queryByRole('group', { name: 'sdk:listActiveFilters' })).toBeNull()
  expect(list().at(-1)!.where).toEqual({ status: { in: ['open'] } })
  click('sdk:listFilters')
  expect(screen.queryByLabelText('domain:field.task.estimate: sdk:listMin')).toBeNull()
  expect(screen.getByRole('combobox', { name: 'domain:field.task.owner' })).toBeTruthy()
})

test('a list without filters or views asks and shows what it did before', async () => {
  const { fetch, list } = server()
  const plain = entityListPage('task', { title: 'tasks.list', layout: ['status'] })
  expect(Object.keys(listKeys(plain))).toEqual(['search', 'sort', 'dir', 'page', 'size'])
  expect(plain).not.toHaveProperty('views')
  mount('/tasks', fetch, plain)
  await screen.findByRole('button', { name: 'Task one' })
  expect(list().at(-1)).not.toHaveProperty('where')
  expect(screen.queryByRole('group', { name: 'sdk:listViews' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'sdk:listFilters' })).toBeNull()
})

test('URL values that are unknown or invalid are dropped', () => {
  const fields = entities.task.fields, names = ['status', 'owner', 'done', 'due', 'estimate']
  for (const raw of [undefined, 'not json', '[1]', 12, '{"title":"a"}']) expect(parseFilters(raw, fields, names)).toEqual({})
  expect(parseFilters({ status: ['open', 'gone'], owner: 5, done: 'yes', due: { from: '2027-02-30', to: '2027-03-01' }, estimate: { min: 1.5, max: 3 } }, fields, names))
    .toEqual({ status: ['open'], due: { to: '2027-03-01' }, estimate: { max: 3 } })
})

test('dates are whole local days and periods follow the local calendar', () => {
  expect(filterWhere({ due: { from: '2027-04-01', to: '2027-04-01' } }, entities.task.fields)).toEqual({ due: { gte: new Date(2027, 3, 1).toISOString(), lt: new Date(2027, 3, 2).toISOString() } })
  expect(periodRange('today', now)).toEqual({ gte: new Date(2027, 3, 1).toISOString(), lt: new Date(2027, 3, 2).toISOString() })
  // 1 April 2027 is a Thursday.
  expect(periodRange('this_week', now)).toEqual({ gte: new Date(2027, 2, 29).toISOString(), lt: new Date(2027, 3, 5).toISOString() })
  expect(periodRange('this_month', now)).toEqual(month)
  expect(periodRange('this_year', now)).toEqual({ gte: new Date(2027, 0, 1).toISOString(), lt: new Date(2028, 0, 1).toISOString() })
  expect(viewWhere({ owner: { me: true }, done: { eq: false } }, {}, now)).toEqual({ owner: { in: [] }, done: { eq: false } })
  expect(combineWhere({}, {})).toBeUndefined()
})
