// @vitest-environment jsdom
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { grants } from './grants'
import { ConsoleProvider, PageView, type Prefill } from '../src/react'
import { entityCreatePage, entityDetailPage, related } from '../src/index'
import type { Manifest } from '../src/check'
import type { Capabilities } from '../src/gate'
import type { ClientRequestInit } from '../src/client'
import { createI18n } from '../src/i18n'

const field = { type: 'text', required: false, readOnly: false, computed: false, userLink: false }
const entities: Manifest['entities'] = {
  parent: { displayField: 'name', fields: { name: field } },
  item: { displayField: 'name', fields: { name: field, note: field, owner: { ...field, type: 'ref', ref: 'parent', refDisplay: 'name' } } },
}
const paths = { detail: '/parents/$parentId', create: '/items/new', item: '/items/$itemId' }
const id = { kind: 'id' as const, entity: 'parent' }
const routes = [
  { ...entityDetailPage('parent', { title: 'parents.detail', recordParam: 'parentId', layout: ['name', related('item', 'owner', ['note'], 'parents.items')] }), path: paths.detail, source: 'a', links: {} },
  { ...entityCreatePage('item', { title: 'items.new', layout: ['name', 'owner'] }), path: paths.create, source: 'b', links: {} },
  { ...entityDetailPage('item', { title: 'items.detail', recordParam: 'itemId', layout: ['name'] }), params: { itemId: { ...id, entity: 'item' } }, path: paths.item, source: 'c', links: {} },
] as Manifest['routes']
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const item = (n: number) => ({ id: 'item-' + n, version: 1, name: 'Item ' + n, note: 'Note ' + n, owner: 'p' })
type Query = { entity: string; where?: unknown; cursor?: string; limit: number }
function server(options: { empty?: boolean; refused?: boolean } = {}) {
  const queries: Query[] = [], writes: unknown[] = [], urls: string[] = []
  const fetch = async (url: string, init: ClientRequestInit) => {
    urls.push(url)
    if (url === '/query') {
      const query = JSON.parse(String(init.body)) as Query
      queries.push(query)
      if (options.refused) return json({ error: 'field_forbidden' }, 403)
      if (query.entity === 'parent') return json({ data: [{ id: 'p', name: 'Alpha' }, { id: 'q', name: 'Beta' }], next_cursor: null })
      if (options.empty) return json({ data: [], next_cursor: null })
      return json(query.cursor ? { data: [item(2)], next_cursor: null } : { data: [item(1)], next_cursor: 'second' })
    }
    if (init.method === 'POST') { writes.push(JSON.parse(String(init.body))); return json({ ...item(3), version: 1 }) }
    return json({ id: 'p', version: 1, name: 'Alpha' })
  }
  return { fetch, queries, writes, urls }
}
const navigate = vi.fn()
const caps = () => grants(entities)
function view(fetch: ReturnType<typeof server>['fetch'], options: { caps?: Capabilities; create?: boolean; prefill?: Prefill; manifest?: Manifest['routes'] } = {}) {
  const manifest = options.manifest ?? routes, route = manifest[options.create ? 1 : 0]
  return h(ConsoleProvider, { caps: options.caps ?? caps(), identity: { actorId: 'a', orgId: 'o' }, t: (key: string) => key, fetch }, h(PageView, { definition: route, route, routes: manifest, entities, params: options.create ? {} : { parentId: 'p' }, search: {}, navigate, prefill: options.prefill }))
}
afterEach(() => { cleanup(); navigate.mockReset() })

test('a card reads one query per page, links rows and loads more on demand', async () => {
  const api = server()
  render(view(api.fetch))
  expect(await screen.findByRole('heading', { name: 'ui:parents.items' })).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: 'Item 1' }))
  expect(navigate).toHaveBeenLastCalledWith('/items/item-1')
  expect(screen.getByText('Note 1')).toBeTruthy()
  expect(api.queries).toHaveLength(1)
  expect(api.queries[0]).toMatchObject({ entity: 'item', where: { owner: { eq: 'p' } }, limit: 25 })
  fireEvent.click(screen.getByRole('button', { name: 'sdk:loadMore' }))
  expect(await screen.findByRole('button', { name: 'Item 2' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Item 1' })).toBeTruthy()
  expect(api.queries).toHaveLength(2)
  expect(api.queries[1]).toMatchObject({ cursor: 'second', where: { owner: { eq: 'p' } } })
  expect(screen.queryByRole('button', { name: 'sdk:loadMore' })).toBeNull()
})

test('the empty card offers a create form that carries the reference', async () => {
  render(view(server({ empty: true }).fetch))
  expect(await screen.findByText('sdk:empty')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'sdk:create' }))
  expect(navigate).toHaveBeenLastCalledWith('/items/new', { entity: 'item', field: 'owner', id: 'p' })
})

test.each(['entity', 'reference field'] as const)('without read permission on the %s there is no card and no query', async denied => {
  const api = server(), permissions = caps()
  if (denied === 'entity') delete permissions.entities.item
  else permissions.entities.item.readable = ['id', 'version', 'name', 'note']
  render(view(api.fetch, { caps: permissions }))
  expect(await screen.findByText('Alpha')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'ui:parents.items' })).toBeNull()
  expect(api.queries).toHaveLength(0)
})

test('a refused query removes the card and keeps the record', async () => {
  const api = server({ refused: true })
  render(view(api.fetch))
  expect(await screen.findByText('Alpha')).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'ui:parents.items' })).toBeNull())
  expect(api.queries.length).toBeGreaterThan(0)
})

test('no create link without the permission, or when the form cannot save the reference', async () => {
  const denied = caps(); denied.entities.item.operations = ['read']
  const unwritable = caps(); unwritable.entities.item.writable = ['name']
  const unplaced = [routes[0], { ...routes[1], layout: ['name'] }, routes[2]] as Manifest['routes']
  for (const options of [{ caps: denied }, { caps: unwritable }, { manifest: unplaced }]) {
    render(view(server().fetch, options))
    await screen.findByRole('button', { name: 'Item 1' })
    expect(screen.queryByRole('button', { name: 'sdk:create' })).toBeNull()
    cleanup()
  }
})

const prefill: Prefill = { entity: 'item', field: 'owner', id: 'p' }
const picker = () => screen.getByRole('combobox', { name: 'domain:field.item.owner' }) as unknown as { value: string }

test('the create form starts with the reference, which is saved unless the user changes it', async () => {
  const api = server()
  render(view(api.fetch, { create: true, prefill }))
  await waitFor(() => expect(picker().value).toBe('Alpha'))
  fireEvent.change(screen.getByLabelText('domain:field.item.name'), { target: { value: 'New' } })
  fireEvent.click(screen.getByText('sdk:save'))
  await waitFor(() => expect(api.writes).toEqual([{ name: 'New', owner: 'p' }]))
})

test('the prefilled reference can be changed and cleared', async () => {
  const api = server()
  render(view(api.fetch, { create: true, prefill }))
  await waitFor(() => expect(picker().value).toBe('Alpha'))
  fireEvent.focus(picker() as never)
  fireEvent.click(await screen.findByRole('option', { name: 'Beta' }))
  expect(picker().value).toBe('Beta')
  fireEvent.click(screen.getByRole('button', { name: /sdk:clearValue/ }))
  expect(picker().value).toBe('')
  fireEvent.change(screen.getByLabelText('domain:field.item.name'), { target: { value: 'New' } })
  fireEvent.click(screen.getByText('sdk:save'))
  await waitFor(() => expect(api.writes).toEqual([{ name: 'New' }]))
})

test('leaving an untouched prefilled form asks nothing, and a foreign prefill is ignored', async () => {
  const confirm = vi.spyOn(globalThis as unknown as { confirm(): boolean }, 'confirm').mockReturnValue(false)
  render(view(server().fetch, { create: true, prefill }))
  await waitFor(() => expect(picker().value).toBe('Alpha'))
  fireEvent.click(screen.getByText('sdk:cancel'))
  expect(confirm).not.toHaveBeenCalled()
  cleanup()
  render(view(server().fetch, { create: true, prefill: { ...prefill, entity: 'parent' } }))
  expect(picker().value).toBe('')
  confirm.mockRestore()
})

test('card titles and columns follow the active language', async () => {
  const typed: Manifest['entities'] = { parent: entities.parent, item: { displayField: 'starts', fields: {
    starts: { ...field, type: 'datetime' }, seats: { ...field, type: 'int' }, paid: { ...field, type: 'bool' }, owner: entities.item.fields.owner } } }
  const starts = '2026-07-01T10:00:00.000Z'
  const api = vi.fn(async (url: string) => url === '/query' ? json({ data: [{ id: 'item-1', version: 1, starts, seats: 12345, paid: true, owner: 'p' }], next_cursor: null }) : json({ id: 'p', version: 1, name: 'Alpha' }))
  const i18n = createI18n({ languages: ['en', 'cs'], profile: { language: 'cs' }, catalogs: Object.fromEntries(['en', 'cs'].map(language => [language, {
    domain: { 'entity.item_one': 'item', 'entity.item_few': 'items', 'entity.item_many': 'items', 'entity.item_other': 'items' }, ui: {} }])) })
  const route = { ...entityDetailPage('parent', { title: 'parents.detail', recordParam: 'parentId', layout: ['name', related('item', 'owner', ['seats', 'paid'], 'parents.items')] }), path: paths.detail, source: 'a', links: {} } as Manifest['routes'][number]
  const manifest = [route, { ...routes[2], layout: ['starts'] }] as Manifest['routes']
  render(h(ConsoleProvider, { caps: grants(typed), identity: { actorId: 'a', orgId: 'o' }, t: i18n.t, i18n, fetch: api }, h(PageView, { definition: route, route, routes: manifest, entities: typed, params: { parentId: 'p' }, search: {}, navigate })))
  const date = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(starts))
  expect(await screen.findByRole('button', { name: date })).toBeTruthy()
  expect(screen.getByText(new Intl.NumberFormat('cs-CZ').format(12345).replace(/\s/g, ' '))).toBeTruthy()
  expect(screen.getByText('Ano')).toBeTruthy()
})
