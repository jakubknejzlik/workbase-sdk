// @vitest-environment jsdom
process.env.TZ = 'Europe/Prague'
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { grants } from './grants'
import { ConsoleProvider, PageView } from '../src/react'
import { entityCreatePage, entityDetailPage, entityEditPage, entityListPage } from '../src/index'
import type { ClientRequestInit } from '../src/client'
import { createI18n } from '../src/i18n'
import { formatScalar, localInput, storedInstant } from '../src/react/values'

const field = (type: string, required = false) => ({ type, required, readOnly: false, computed: false, userLink: false })
const names = ['name', 'starts', 'seats', 'price', 'paid', 'notes']
const meta = { displayField: 'name', fields: { name: field('text', true), starts: field('datetime'), seats: field('int'), price: field('float'), paid: field('bool'), notes: field('text') } }
const links = { list: { to: '/items', bind: {} }, detail: { to: '/items/$itemId', bind: { itemId: 'record.id' } } }
// Seconds, milliseconds and surrounding line breaks must all survive an edit of something else.
const row = { id: 'x', version: 1, name: 'Synthetic', starts: '2026-12-23T12:00:30.500Z', seats: 12345, price: 1234.5625, paid: true, notes: 'First\nSecond\n' }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
type Mode = 'list' | 'detail' | 'edit' | 'create'
function view(mode: Mode, fetch: (url: string, init: ClientRequestInit) => Promise<Response>, language: 'en' | 'cs' = 'en', metadata = meta) {
  const i18n = createI18n({ languages: ['en', 'cs'], profile: { language }, catalogs: Object.fromEntries(['en', 'cs'].map(lang => [lang, {
    domain: { 'entity.probe_one': 'item', 'entity.probe_few': 'items', 'entity.probe_many': 'items', 'entity.probe_other': 'items', ...Object.fromEntries(names.map(name => ['field.probe.' + name, name])) }, ui: { title: 'Title' } }])) })
  const options = { title: 'title', layout: names, recordParam: 'itemId' }
  const page = mode === 'list' ? entityListPage('probe', options) : mode === 'detail' ? entityDetailPage('probe', options) : mode === 'edit' ? entityEditPage('probe', options) : entityCreatePage('probe', options)
  const definition = { ...page, source: 'ui/items.ts', path: '/items', links }
  return h(ConsoleProvider, { caps: grants({ probe: metadata }), identity: { actorId: 'a', orgId: 'one' }, t: i18n.t, i18n, fetch }, h(PageView, { definition, route: definition, entities: { probe: metadata }, params: { itemId: 'x' }, search: {}, navigate: () => {} }))
}
const server = (record: Record<string, unknown> = row) => vi.fn(async (_url: string, init: ClientRequestInit) =>
  init.method === 'PATCH' || init.method === 'POST' && !String(init.body).includes('"entity"') ? json({ ...record, ...JSON.parse(String(init.body)), id: 'x', version: 2 })
    : init.method === 'POST' ? json({ data: [record], next_cursor: null }) : json(record))
const writes = (fetch: ReturnType<typeof server>) => fetch.mock.calls.filter(([url]) => url.startsWith('/api/')).filter(([, init]) => init.method !== 'GET').map(([, init]) => JSON.parse(String(init.body)))
const control = async (name: string) => await screen.findByLabelText(name) as unknown as { value: string; checked: boolean; indeterminate: boolean; type: string; tagName: string; step: string }
type Dom = { textContent: string; querySelectorAll(selector: string): Iterable<{ textContent: string }> & { length: number } }
afterEach(cleanup)

test.each([['en', 'en', 'Yes'], ['cs', 'cs-CZ', 'Ano']] as const)('list and detail format stored values for %s', async (language, locale, yes) => {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Prague' }).format(new Date(row.starts))
  for (const mode of ['detail', 'list'] as const) {
    const page = render(view(mode, server(), language)), dom = page.container as unknown as Dom
    await screen.findByText(date)
    expect(screen.getByText(new Intl.NumberFormat(locale).format(12345).replace(/\s/g, ' '))).toBeTruthy()
    expect(screen.getByText(new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(1234.5625).replace(/\s/g, ' '))).toBeTruthy()
    expect(screen.getByText(yes)).toBeTruthy()
    expect(dom.textContent).not.toContain(row.starts)
    // Line breaks are kept where the whole record is read.
    expect(!!dom.querySelectorAll('.wb-multiline').length).toBe(mode === 'detail')
    cleanup()
  }
})
test('an empty value stays empty', async () => {
  const container = render(view('detail', server({ id: 'x', version: 1, name: 'Synthetic', starts: null, seats: null, price: null, paid: null, notes: null }))).container as unknown as Dom
  await screen.findByText('Synthetic')
  expect([...container.querySelectorAll('.wb-field > span')].map(node => node.textContent)).toEqual(['Synthetic', '', '', '', '', ''])
})
test('datetime text follows the browser zone and keeps the precision it arrived with', () => {
  expect(localInput(row.starts)).toBe('2026-12-23T13:00:30.500')
  expect(localInput('2026-07-01T10:00:00.000Z')).toBe('2026-07-01T12:00')
  expect(localInput('2026-07-01 10:00:00')).toBe('2026-07-01T12:00')
  expect(localInput(null)).toBe('')
  expect(storedInstant('2026-07-01T12:00', undefined)).toBe('2026-07-01T10:00:00.000Z')
  expect(storedInstant('2026-12-23T13:00:30.500', row.starts)).toBe(row.starts)
  // The second occurrence of a repeated hour is not moved to the first one.
  expect(storedInstant('2026-10-25T02:30', '2026-10-25T01:30:00Z')).toBe('2026-10-25T01:30:00Z')
  expect(formatScalar('not a date', 'datetime', 'en')).toBeUndefined()
})
test('edit uses suitable inputs and an unchanged form sends nothing', async () => {
  const fetch = server()
  render(view('edit', fetch))
  const starts = await control('starts')
  // The DOM may drop trailing zeros of the fraction.
  expect([starts.type, starts.value, starts.step]).toEqual(['datetime-local', expect.stringMatching(/^2026-12-23T13:00:30\.50{0,2}$/), '0.001'])
  expect((await control('notes')).tagName).toBe('TEXTAREA')
  expect((await control('notes')).value).toBe(row.notes)
  expect((await control('name')).tagName).toBe('INPUT')
  expect((await control('paid')).checked).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(writes(fetch)).toEqual([])
})
test('editing one field leaves the exact datetime and long text alone', async () => {
  const fetch = server()
  render(view('edit', fetch))
  fireEvent.change(await control('seats'), { target: { value: '5' } })
  // Changing the time and changing it back is no change either.
  fireEvent.change(await control('starts'), { target: { value: '2026-12-24T08:00' } })
  fireEvent.change(await control('starts'), { target: { value: '2026-12-23T13:00:30.500' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes(fetch)).toEqual([{ seats: 5 }]))
})
test('datetime and optional boolean can be changed and cleared', async () => {
  const fetch = server()
  render(view('edit', fetch))
  fireEvent.change(await control('starts'), { target: { value: '2026-07-01T12:00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Clear value: starts' }))
  expect((await control('starts')).value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'Clear value: paid' }))
  expect((await control('paid')).indeterminate).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes(fetch)).toEqual([{ starts: null, paid: null }]))
})
test('a partly typed datetime is refused instead of being dropped', async () => {
  const fetch = server()
  render(view('edit', fetch))
  Object.defineProperty(await control('starts'), 'validity', { value: { badInput: true } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect((await screen.findAllByText('Check the form')).length).toBeGreaterThan(0)
  expect(writes(fetch)).toEqual([])
})
// Chromium reports '' with badInput while some segments remain, and then no value change for the last one.
async function emptyBySegments(name: string) {
  const input = await control(name), validity = { badInput: true }
  Object.defineProperty(input, 'validity', { configurable: true, value: validity })
  fireEvent.change(input, { target: { value: '' } })
  fireEvent.keyUp(input, { key: 'Delete' })
  validity.badInput = false
  fireEvent.keyUp(input, { key: 'Delete' })
}
test('a datetime emptied segment by segment is cleared, and a required one blocks the save', async () => {
  const optional = server()
  render(view('edit', optional))
  await emptyBySegments('starts')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes(optional)).toEqual([{ starts: null }]))
  cleanup()
  const required = server()
  render(view('edit', required, 'en', { ...meta, fields: { ...meta.fields, starts: field('datetime', true) } }))
  await emptyBySegments('starts')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect((await screen.findAllByText('Required')).length).toBeGreaterThan(0)
  expect(writes(required)).toEqual([])
})
test('a key released on an unedited blank datetime clears nothing', async () => {
  // A stored value the input cannot show is left alone.
  const fetch = server({ ...row, starts: 'not a date' })
  render(view('edit', fetch))
  fireEvent.keyUp(await control('starts'), { key: 'Tab' })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(writes(fetch)).toEqual([])
})
test('create sends ISO instants, and an unchecked required boolean as false', async () => {
  const fetch = server()
  render(view('create', fetch, 'en', { ...meta, fields: { ...meta.fields, paid: field('bool', true) } }))
  fireEvent.change(await control('name'), { target: { value: 'New' } })
  fireEvent.change(await control('starts'), { target: { value: '2026-07-01T12:00' } })
  expect((await control('paid')).indeterminate).toBe(false)
  expect(screen.queryByRole('button', { name: 'Clear value: paid' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes(fetch)).toEqual([{ name: 'New', starts: '2026-07-01T10:00:00.000Z', paid: false }]))
})
const formatted = () => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Prague' }).format(new Date(row.starts)).replace(/\s/g, ' ')
test('a datetime that names a record is formatted in the list title', async () => {
  render(view('list', server(), 'en', { ...meta, displayField: 'starts' }))
  await screen.findByRole('list')
  expect(screen.getAllByRole('button').map(node => (node as unknown as { textContent: string }).textContent.replace(/\s/g, ' '))).toContain(formatted())
})
test('a reference named by a datetime reads formatted', async () => {
  const i18n = createI18n({ languages: ['en'], catalogs: { en: { domain: { 'field.probe.link': 'link' }, ui: { title: 'Title' } } } })
  const entities = { probe: { displayField: 'id', fields: { link: { ...field('ref'), ref: 'other', refDisplay: 'due' } } }, other: { displayField: 'due', fields: { due: field('datetime') } } }
  const definition = { ...entityDetailPage('probe', { title: 'title', layout: ['link'], recordParam: 'itemId' }), source: 'ui/items.ts', path: '/items', links }
  const fetch = async (url: string) => url === '/query'
    ? json({ data: [{ id: 'x', __labels: { link: { status: 'ok', entity: 'other', display: 'due', row: { id: 'o', due: row.starts } } } }], next_cursor: null })
    : json({ id: 'x', version: 1, link: 'o' })
  render(h(ConsoleProvider, { caps: grants(entities), identity: { actorId: 'a', orgId: 'one' }, t: i18n.t, i18n, fetch }, h(PageView, { definition, route: definition, entities, params: { itemId: 'x' }, search: {}, navigate: () => {} })))
  expect(await screen.findByText(formatted())).toBeTruthy()
})
test('reloading the server copy refreshes the datetime input', async () => {
  let current = row
  const fetch = vi.fn(async (_url: string, init: ClientRequestInit) => {
    if (init.method !== 'PATCH') return json(current)
    current = { ...row, starts: '2026-07-01T10:00:00.000Z', version: 2 }
    return json({ error: 'version_conflict' }, 409)
  })
  render(view('edit', fetch))
  fireEvent.change(await control('starts'), { target: { value: '2026-08-01T09:00' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Reload server copy' }))
  await waitFor(async () => expect((await control('starts')).value).toBe('2026-07-01T12:00'))
})
