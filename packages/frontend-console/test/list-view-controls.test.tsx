import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import i18next from 'i18next'
import { DisplayMenu } from '../../console-generated/src/display-menu'
import { GeneratedReadPage } from '../../console-generated/src/screens'
import { validateListSearch } from '../../console-generated/src/list-model'
import { changeSavedViews, clearSavedViews, savedViewsKey, type SavedViewsScope } from '../../console-generated/src/saved-views'
import { clearListPreferences, listPreferencesKey } from '../../console-generated/src/list-preferences'
import type { Model, Capabilities, ReadQuery } from '../../console-generated/src/read'
import en from '../src/locales/en.json'
import cs from '../src/locales/cs.json'

const scope: SavedViewsScope = { instance: 'view-composition', userId: 'owner', orgId: 'org' }
const definition: Model['entities'][string] = { fields: { id: { type: 'string' }, name: { type: 'string' }, status: { type: 'string' }, created: { type: 'datetime' } }, columns: ['name', 'status', 'created'], relations: {}, routes: { list: '', detail: '' }, list: { export: true, columns: [{ field: 'name' }, { field: 'status' }, { field: 'created', defaultVisible: false }] } }
const model: Model = { instance: scope.instance, revision: 1, limits: { root: 100, maxOffset: 100, children: 20, relations: 4, exists: 4 }, entities: { entries: definition, other: definition } }
const caps: Capabilities = { revision: 1, entities: Object.fromEntries(['entries', 'other'].map(entity => [entity, { readable: Object.keys(definition.fields), writable: [], operations: ['read'] }])) }
const state = { search: '', sort: null, userFilters: [], presetFilters: [], limit: 30 }
function storage() { const values = new Map<string, string>(); return { getItem: vi.fn((key: string) => values.get(key) ?? null), setItem: vi.fn((key: string, value: string) => { values.set(key, value) }), removeItem: vi.fn((key: string) => { values.delete(key) }), key: (index: number) => [...values.keys()][index] ?? null, get length() { return values.size } } }
let store: ReturnType<typeof storage>
const clients: QueryClient[] = []
beforeEach(() => { store = storage(); vi.stubGlobal('localStorage', store); vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); vi.spyOn(window, 'scrollTo').mockImplementation(() => {}) })
afterEach(() => { clients.splice(0).forEach(client => client.clear()); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function mount(language: 'en' | 'cs' = 'en', verified = true) {
  changeSavedViews(scope, 'entries', { kind: 'save', name: 'Alpha', state })
  changeSavedViews(scope, 'entries', { kind: 'save', name: 'Beta', state: { ...state, sort: { key: 'created', direction: 'desc' } } })
  const copy = language === 'cs' ? cs : en, label = language === 'cs' ? 'Zobrazení' : 'View'
  const i18n = i18next.createInstance(); await i18n.use(initReactI18next).init({ lng: language, resources: { [language]: { translation: { ...copy, field_name: 'Name', field_status: 'Status', field_created: 'Created' } } } })
  const request = vi.fn(async (query: ReadQuery) => ({ data: [{ id: '1', name: 'Entry', status: 'Active', created: '2026-11-17T00:00:00Z' }], next_cursor: null, total: 1, offset: query.offset, limit: query.limit }))
  type Context = { scope?: SavedViewsScope; entity: string; model: Model }
  let update!: (context: Context) => void
  function Fixture() {
    const [context, setContext] = useState<Context>({ scope: verified ? scope : undefined, entity: 'entries', model }); update = setContext
    return <GeneratedReadPage model={context.model} caps={caps} orgId={context.scope?.orgId ?? 'org'} entity={context.entity} request={request} savedViewsScope={context.scope} />
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }); clients.push(client)
  const root = createRootRoute(), route = createRoute({ getParentRoute: () => root, path: '/o/$orgId/e/$entity', validateSearch: validateListSearch, component: Fixture })
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/o/org/e/entries'] }) }); await router.load()
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider></I18nextProvider>)
  await screen.findByText('Entry'); store.setItem.mockClear(); store.removeItem.mockClear()
  const trigger = () => screen.getByRole('button', { name: label })
  const open = async () => { await user.click(trigger()); return screen.findByRole('dialog', { name: label }) }
  const user = userEvent.setup()
  return { copy, label, request, router, user, trigger, open, update }
}

it.each(['en', 'cs'] as const)('D3 %s has one named Popover, direct sections, separate Export and Enter/Space/Escape', async language => {
  const { copy, label, user, trigger, open } = await mount(language)
  expect(screen.getAllByRole('button', { name: label })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: copy.savedViewsMenu })).toBeNull()
  expect(screen.queryByRole('button', { name: copy.listDisplay })).toBeNull()
  const button = trigger(), exp = screen.getByRole('button', { name: copy.listExport })
  expect(button.closest('.list-v2-actions')).toBe(exp.parentElement)
  expect(button.getAttribute('aria-haspopup')).toBe('dialog')
  expect(button.title).toBe(label)
  for (const key of ['{Enter}', ' ']) {
    button.focus(); await user.keyboard(key)
    const panel = await screen.findByRole('dialog', { name: label })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(button.getAttribute('aria-controls')).toBe(panel.id)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(within(panel).getByRole('group', { name: copy.savedViewsHeading })).toBeTruthy()
    expect(within(panel).getByRole('region', { name: copy.listDisplayHeading })).toBeTruthy()
    expect(within(panel).getByRole('checkbox', { name: 'Status' })).toBe(document.activeElement)
    const sections = [within(panel).getByRole('region', { name: copy.listDisplayHeading }), within(panel).getByRole('group', { name: copy.savedViewsHeading })]
    expect(sections[0].compareDocumentPosition(sections[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(panel).getByRole('checkbox', { name: 'Status' })).toBeTruthy()
    expect(within(panel).queryByRole('button', { name: copy.listExport })).toBeNull()
    expect(within(panel).queryByRole('menu')).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(button))
  }
  await open(); await user.click(button.querySelector('svg')!)
  await waitFor(() => expect(document.activeElement).toBe(button))
  expect(store.setItem).not.toHaveBeenCalled()
})
it.each(['en', 'cs'] as const)('D3 %s Tab and Shift+Tab traverse one sequence and wrap across both bodies', async language => {
  const { copy, user, open } = await mount(language)
  const panel = await open()
  const expected = [within(panel).getByRole('checkbox', { name: 'Status' }), within(panel).getByRole('button', { name: copy.listDisplayMoveDown.replace('{{column}}', 'Status') }), within(panel).getByRole('checkbox', { name: 'Created' }), within(panel).getByRole('button', { name: copy.listDisplayMoveUp.replace('{{column}}', 'Created') }), within(panel).getByRole('button', { name: 'Alpha' }), within(panel).getByRole('button', { name: 'Beta' }), within(panel).getByRole('button', { name: copy.savedViewsSaveNew }), within(panel).getByRole('button', { name: copy.savedViewsClose }), within(panel).getByRole('button', { name: copy.savedViewsApplyView }), within(panel).getByRole('checkbox', { name: copy.listDisplayCompact }), within(panel).getByRole('button', { name: copy.listDisplayReset })]
  for (const element of expected) { expect(document.activeElement).toBe(element); await user.tab() }
  expect(document.activeElement).toBe(expected[0])
  for (const element of [...expected].reverse()) { await user.tab({ shift: true }); expect(document.activeElement).toBe(element) }
})
it('D3 candidate requires Apply, cancel makes no write, Apply preserves columns and returns focus', async () => {
  const { copy, user, open, router, trigger } = await mount()
  let panel = await open()
  await user.click(within(panel).getByRole('button', { name: 'Beta' }))
  expect(router.state.location.search.sort).toBeUndefined()
  await user.click(within(panel).getByRole('button', { name: copy.savedViewsClose }))
  expect(store.setItem).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger())
  panel = await open()
  await user.click(within(panel).getByRole('checkbox', { name: 'Created' }))
  const preferences = store.getItem(listPreferencesKey(scope, 'entries'))
  store.setItem.mockClear()
  await user.click(within(panel).getByRole('button', { name: 'Beta' }))
  await user.click(within(panel).getByRole('button', { name: copy.savedViewsApplyView }))
  await waitFor(() => expect(router.state.location.search.sort).toBe('created'))
  expect(store.getItem(listPreferencesKey(scope, 'entries'))).toBe(preferences)
  expect(store.setItem).not.toHaveBeenCalled()
  await waitFor(() => expect(document.activeElement).toBe(trigger()))
})
it('D3 column moves retain the exact DOM row and focus at the boundary, with independent persistence', async () => {
  const { copy, user, open, request, router } = await mount()
  const panel = await open(), query = router.state.location.search, calls = request.mock.calls.length
  const saved = store.getItem(savedViewsKey(scope, 'entries'))
  const down = within(panel).getByRole('button', { name: copy.listDisplayMoveDown.replace('{{column}}', 'Status') }), row = down.parentElement
  await user.click(down)
  const up = within(panel).getByRole('button', { name: copy.listDisplayMoveUp.replace('{{column}}', 'Status') })
  expect(up.parentElement).toBe(row); expect(document.activeElement).toBe(up)
  expect(down).toHaveProperty('disabled', true)
  await user.keyboard(' ')
  expect(document.activeElement).toBe(down); expect(down.parentElement).toBe(row)
  await user.click(within(panel).getByRole('checkbox', { name: copy.listDisplayCompact }))
  await user.click(within(panel).getByRole('checkbox', { name: 'Created' }))
  expect(store.setItem.mock.calls.every(([key]) => key === listPreferencesKey(scope, 'entries'))).toBe(true)
  expect(store.getItem(savedViewsKey(scope, 'entries'))).toBe(saved)
  expect(request.mock.calls).toHaveLength(calls); expect(router.state.location.search).toBe(query)
  expect(screen.queryByRole('img', { name: copy.savedViewsUnsaved })).toBeNull()
})
it.each(['confirm', 'cancel', 'escape'] as const)('D3 naming %s has one dialogue, returns shared trigger focus and writes only on confirm', async action => {
  const { copy, user, open, trigger } = await mount()
  const panel = await open()
  await user.click(within(panel).getByRole('button', { name: copy.savedViewsSaveNew }))
  const dialog = await screen.findByRole('dialog')
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  const input = within(dialog).getByRole('textbox', { name: copy.savedViewsName })
  expect(document.activeElement).toBe(input)
  await user.type(input, 'New view')
  if (action === 'escape') await user.keyboard('{Escape}')
  else await user.click(within(dialog).getByRole('button', { name: action === 'confirm' ? copy.savedViewsConfirm : copy.cancel }))
  await waitFor(() => expect(document.activeElement).toBe(trigger()))
  expect(screen.queryByRole('dialog')).toBeNull()
  if (action === 'confirm') expect(store.setItem.mock.calls.map(([key]) => key)).toEqual([savedViewsKey(scope, 'entries')])
  else { expect(store.setItem).not.toHaveBeenCalled(); expect(store.removeItem).not.toHaveBeenCalled() }
})
it.each(['userId', 'orgId', 'instance', 'entity'] as const)('D3 %s switch closes the shared wrapper and resets pending forms and candidates', async field => {
  const { copy, user, open, update } = await mount()
  const panel = await open()
  await user.click(within(panel).getByRole('button', { name: 'Beta' }))
  const nextScope = field === 'entity' ? scope : { ...scope, [field]: 'other' }
  const nextModel = field === 'instance' ? { ...model, instance: 'other' } : model
  await act(async () => update({ scope: nextScope, entity: field === 'entity' ? 'other' : 'entries', model: nextModel }))
  expect(screen.queryByRole('dialog')).toBeNull()
  const fresh = await open()
  expect(within(fresh).queryByRole('button', { name: 'Beta' })).toBeNull()
  await user.click(within(fresh).getByRole('button', { name: copy.savedViewsSaveNew }))
  await user.type(screen.getByRole('textbox', { name: copy.savedViewsName }), 'Stale')
  const stale = screen.getByRole('button', { name: copy.savedViewsConfirm })
  await act(async () => update({ scope, entity: 'entries', model }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.click(stale)
  expect(store.setItem).not.toHaveBeenCalled()
})
it('D3 logout closes either shared wrapper or confirmation, invalidates saves and leaves Columns usable', async () => {
  const { copy, user, open } = await mount()
  let panel = await open()
  await act(async () => { clearListPreferences(scope); clearSavedViews(scope) })
  expect(screen.queryByRole('dialog')).toBeNull()
  panel = await open()
  expect(within(panel).queryByRole('button', { name: 'Alpha' })).toBeNull()
  expect(within(panel).queryByRole('button', { name: copy.savedViewsSaveNew })).toBeNull()
  expect(within(panel).getByRole('checkbox', { name: 'Status' })).toBeTruthy()
  await user.keyboard('{Escape}')
  expect(store.setItem).not.toHaveBeenCalled()
})
it('D3 logout discards an open naming form and its captured submit handler', async () => {
  const { copy, user, open } = await mount()
  await user.click(within(await open()).getByRole('button', { name: copy.savedViewsSaveNew }))
  await user.type(screen.getByRole('textbox', { name: copy.savedViewsName }), 'Late')
  const stale = screen.getByRole('button', { name: copy.savedViewsConfirm })
  await act(async () => clearSavedViews(scope))
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.click(stale)
  expect(store.setItem).not.toHaveBeenCalled()
})
it('D3 Columns-only fallback has no personal views and resets its wrapper on verified identity change', async () => {
  const { copy, user, open, update } = await mount('en', false)
  const panel = await open()
  expect(within(panel).queryByRole('button', { name: 'Alpha' })).toBeNull()
  await user.click(within(panel).getByRole('checkbox', { name: 'Created' }))
  expect(store.setItem).not.toHaveBeenCalled()
  await act(async () => update({ scope, entity: 'entries', model }))
  expect(screen.queryByRole('dialog')).toBeNull()
  const fresh = await open()
  expect(within(fresh).getByRole('checkbox', { name: 'Created' }).getAttribute('aria-checked')).toBe('false')
  await user.click(within(fresh).getByRole('button', { name: copy.listDisplayReset }))
})
it('D3 Reset closes and focuses View; outside Search and Export retain their focus and menu semantics', async () => {
  const { copy, user, open, trigger } = await mount()
  await user.click(within(await open()).getByRole('button', { name: copy.listDisplayReset }))
  await waitFor(() => expect(document.activeElement).toBe(trigger()))
  await open()
  const search = screen.getByRole('searchbox', { name: copy.search })
  await user.click(search)
  await waitFor(() => expect(document.activeElement).toBe(search))
  await open()
  const exp = screen.getByRole('button', { name: copy.listExport })
  await user.click(exp)
  const menu = await screen.findByRole('menu')
  expect(within(menu).getByRole('menuitem', { name: copy.listExportXlsx })).toBeTruthy()
  expect(within(menu).getByRole('menuitem', { name: copy.listExportCsv })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(document.activeElement).toBe(exp))
  expect(store.setItem.mock.calls.every(([key]) => key === listPreferencesKey(scope, 'entries'))).toBe(true)
})

// Regression: the composed Columns body must inherit the same local tokens as Settings.
it.each([true, false])('D3 Columns inherits display token scope with verified saved views %s and keeps one scroll owner', async verified => {
  const { copy, open } = await mount('en', verified)
  const panel = await open()
  const columns = within(panel).getByRole('region', { name: copy.listDisplayHeading })
  expect(columns.hasAttribute('data-list-display')).toBe(true)
  expect(within(columns).getByRole('checkbox', { name: 'Status' }).closest('[data-list-display]')).toBe(columns)
  expect(panel.querySelector('[data-list-display-footer]')?.closest('[data-list-display]')).toBe(panel)
  expect(panel.className).toContain('75dvh'); expect(panel.classList.contains('overflow-hidden')).toBe(true)
  const body = panel.querySelector('[data-list-view-scroll]')!
  expect(body.className).toContain('min-h-0'); expect(body.className).toContain('overflow-y-auto'); expect(body.className).toContain('max-h-82.5')
  expect(body.contains(columns)).toBe(true)
  expect(body.contains(panel.querySelector('[data-list-display-heading]'))).toBe(false)
  expect(body.contains(panel.querySelector('[data-list-display-footer]'))).toBe(false)
  if (verified) expect(body.contains(within(panel).getByRole('button', { name: copy.savedViewsClose }))).toBe(true)
  else expect(within(panel).queryByRole('button', { name: copy.savedViewsClose })).toBeNull()
  expect(columns.querySelector('[data-list-display-columns]')?.className).not.toMatch(/overflow|max-h/)
  expect(panel.querySelectorAll('[class*="overflow-y-auto"]')).toHaveLength(1)
})
it('D3 standalone Settings DisplayMenu retains its token scope and original inner scroll', async () => {
  render(<DisplayMenu columns={[{ id: 'status', label: 'Status', visible: true }]} compact={false} labels={{ trigger: 'Settings columns', heading: 'Settings heading', hint: 'Hint', compact: 'Compact', reset: 'Restore', moveUp: c => `Up ${c}`, moveDown: c => `Down ${c}` }} onToggle={vi.fn()} onMove={vi.fn()} onCompact={vi.fn()} onReset={vi.fn()} />)
  await userEvent.click(screen.getByRole('button', { name: 'Settings columns' }))
  const panel = screen.getByRole('dialog', { name: 'Settings heading' })
  expect(panel.hasAttribute('data-list-display')).toBe(true)
  expect(screen.getByRole('checkbox', { name: 'Status' }).closest('[data-list-display]')).toBe(panel)
  expect(panel.classList.contains('overflow-hidden')).toBe(true)
  expect(panel.querySelector('[data-list-display-columns]')?.className).toContain('max-h-82.5')
  expect(panel.querySelector('[data-list-display-columns]')?.className).toContain('overflow-y-auto')
})

it.each(['en', 'cs'] as const)('ZOBR4 %s Filters uses the existing hidden sliders icon', async language => {
  const { copy } = await mount(language)
  const filter = screen.getByRole('button', { name: copy.sortAndFilter })
  expect(filter.querySelectorAll('svg')).toHaveLength(1)
  expect(filter.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
})

it('a rejected saved-view navigation is contained and the control stays usable', async () => {
  const { SavedViewsControls } = await import('../../console-generated/src/saved-views-controls')
  changeSavedViews(scope, 'entries', { kind: 'save', name: 'Alpha', state })
  const i18n = i18next.createInstance(); await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } } })
  const unhandled = vi.fn(); process.on('unhandledRejection', unhandled)
  const onApply = vi.fn(() => Promise.reject(new Error('route failed')))
  render(<I18nextProvider i18n={i18n}><SavedViewsControls scope={scope} entity="entries" state={state as never} current="a" initial="a" fingerprint={() => 'b'} onApply={onApply} /></I18nextProvider>)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.savedViewsMenu }))
  await user.click(await screen.findByRole('button', { name: en.savedViewsApplyView }))
  await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1))
  await new Promise(resolve => setTimeout(resolve, 20))
  process.off('unhandledRejection', unhandled)
  expect(unhandled).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: en.savedViewsMenu })).toBeTruthy()
})
