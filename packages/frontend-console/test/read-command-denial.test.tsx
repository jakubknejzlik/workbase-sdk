import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import i18next from 'i18next'
import type { ConsoleModelContract } from '@workbasehq/core/console-contract'
import { ReadPage } from '../src/read'
import { adaptConsoleModel, refreshRuntimeModel } from '../src/api/runtime-model'
import en from '../src/locales/en.json'

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ latestLocation: { pathname: '/o/org/e/entries' } }),
  useLocation: () => ({ search: {} }), useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))
const cleanups: (() => void)[] = []
afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()); vi.unstubAllGlobals() })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
function document(): ConsoleModelContract {
  const command = (name: string) => ({ name: `entries/${name}`, permission: { entity: 'entries', operation: 'update' }, additionalPermissions: [], ui: { label: { en: name }, replacesCrud: 'update' }, inputSchema: { type: 'object', properties: { entry: { type: 'string', referenceEntity: 'entries' } }, required: ['entry'] } })
  return {
    contractVersion: 2, console: { entities: {}, navigation: [], pages: [] },
    model: { instance: 'command-denial', revision: 1, limits: { root: 100, children: 10, relations: 10, exists: 100 }, entities: {
      entries: { displayField: 'name', fields: { id: { type: 'string' }, name: { type: 'string' }, version: { type: 'integer' } }, columns: ['name'], relations: {}, routes: {}, detail: { primaryAction: { command: 'entries/Check' } }, writeSchema: { type: 'object', properties: { name: { type: 'string' } } } },
    }, commands: [command('Check'), command('Fallback')], workflows: [] },
    capabilities: { revision: 1, organization: { role: 'admin' }, commands: ['entries/Check', 'entries/Fallback'], resources: {}, workflows: {}, entities: { entries: { operations: ['read', 'create', 'update', 'delete'], readable: ['id', 'name', 'version'], writable: ['name'] } } },
  } as unknown as ConsoleModelContract
}
async function mount(options: { loss?: 'read' | 'organization' | 'membership' | 'read response'; stale?: boolean; code?: string } = {}) {
  const initial = document(), next = structuredClone(initial)
  if (!options.stale) {
    next.model.commands = next.model.commands.filter(command => command.name !== 'entries/Check')
    next.capabilities.commands = ['entries/Fallback']
    delete next.model.entities.entries.detail!.primaryAction
  }
  if (options.loss === 'read') next.capabilities.entities.entries.operations = ['update']
  const identity = { user: { id: 'actor' }, memberships: [{ organization_id: 'org' }] }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })
  client.setQueryData(['console-model', 'org'], adaptConsoleModel(initial))
  client.setQueryData(['organization', 'org'], identity)
  const modelGate = deferred(), writes: string[] = [], models: string[] = []
  let denied = false
  const fetcher = vi.fn(async (path: string, request?: RequestInit) => {
    if (path === '/me?scope=organization') return Response.json(identity)
    if (path === '/query') return denied && options.loss === 'read response' ? Response.json({ error: 'permission_denied' }, { status: 403 }) : Response.json({ data: [{ id: 'one', name: 'Ada', version: 1 }], next_cursor: null })
    if (path === '/commands/entries/Check') { writes.push(path); denied = true; return Response.json({ error: options.code ?? 'permission_denied' }, { status: 403 }) }
    if (path === '/o/org/console-model') {
      models.push(path); await modelGate.promise
      if (options.loss === 'membership') client.setQueryData(['organization', 'org'], { ...identity, memberships: [] })
      return options.loss === 'organization' ? Response.json({ error: 'organization_forbidden' }, { status: 403 }) : Response.json(next)
    }
    throw new Error(`Unexpected request: ${request?.method} ${path}`)
  })
  vi.stubGlobal('fetch', fetcher)
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, entity_entries: 'Entries', entitySingular_entries: 'Entry', field_name: 'Name' } } } })
  const view = render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><ReadPage orgId="org" entity="entries" id="one" /></QueryClientProvider></I18nextProvider>)
  cleanups.push(() => { modelGate.resolve(); view.unmount(); client.clear() })
  await screen.findByRole('heading', { name: 'Ada' })
  await waitFor(() => expect(client.getQueryState(['organization', 'org'])?.fetchStatus).toBe('idle'))
  fireEvent.click(await screen.findByRole('button', { name: 'Check' }))
  const dialog = await screen.findByRole('dialog', { name: 'Check' }), form = dialog.querySelector('form')!
  fireEvent.submit(form)
  await waitFor(() => expect(models).toHaveLength(1))
  expect(writes).toEqual(['/commands/entries/Check'])
  return { ...view, client, next, writes, form, release: async () => {
    await act(async () => { modelGate.resolve() })
    await waitFor(() => expect(client.getQueryState(['console-model', 'org'])?.fetchStatus).toBe('idle'))
  } }
}
function expectQuietDetail(container: HTMLElement) {
  expect(screen.getByRole('heading', { name: 'Ada' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'No access' })).toBeNull()
  const actions = container.querySelector<HTMLElement>('.wb-write-actions')!
  const edit = within(actions).getByRole('button', { name: 'Edit' })
  expect(edit.classList.contains('bg-primary')).toBe(false)
  expect(actions.querySelector('button.bg-primary')).toBeNull()
  expect(within(actions).queryByRole('button', { name: 'Check' })).toBeNull()
  expect(within(actions).queryByRole('button', { name: 'Fallback' })).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
}
it('command 403 followed by a successful model refresh preserves ReadPage and quiet CRUD Edit without a primary or fallback command', async () => {
  const view = await mount()
  await view.release()
  expect(view.client.getQueryData(['console-model', 'org'])).toEqual(adaptConsoleModel(view.next))
  await waitFor(() => expectQuietDetail(view.container))
  await act(async () => { fireEvent.submit(view.form) })
  expect(view.writes).toEqual(['/commands/entries/Check'])
})
it('a refused command cannot retry during refresh or reappear from a successful stale grant refresh', async () => {
  const view = await mount({ stale: true })
  await act(async () => { fireEvent.submit(view.form) })
  expect(view.writes).toHaveLength(1)
  await view.release()
  await waitFor(() => expectQuietDetail(view.container))
  await act(async () => { await refreshRuntimeModel(view.client, 'org'); fireEvent.submit(view.form) })
  await waitFor(() => expectQuietDetail(view.container))
  expect(view.writes).toHaveLength(1)
})
it.each(['read', 'organization', 'membership', 'read response'] as const)('command denial still fails closed on real %s access loss', async loss => {
  const view = await mount({ loss })
  await view.release()
  await screen.findByRole('heading', { name: 'No access' })
  expect(screen.queryByRole('heading', { name: 'Ada' })).toBeNull()
  expect(view.container.querySelector('.wb-write-actions')).toBeNull()
  await act(async () => { fireEvent.submit(view.form) })
  expect(view.writes).toHaveLength(1)
})
it.each(['organization_forbidden', 'membership_required'])('%s keeps the whole-resource denial latch even if the model still grants CRUD', async code => {
  const view = await mount({ code, stale: true })
  await view.release()
  await screen.findByRole('heading', { name: 'No access' })
  expect(view.container.querySelector('.wb-write-actions')).toBeNull()
  expect(view.writes).toHaveLength(1)
})
it('an already captured mutation function refuses dispatch both during denial refresh and after stale authority returns', async () => {
  const view = await mount({ stale: true })
  const mutations = view.client.getMutationCache().getAll()
  expect(mutations).toHaveLength(1)
  const dispatch = mutations[0].options.mutationFn!
  const context = { client: view.client, meta: undefined, mutationKey: undefined }
  await act(async () => { await expect(dispatch({ entry: 'one' }, context)).rejects.toMatchObject({ code: 'action_unavailable' }) })
  expect(view.writes).toHaveLength(1)
  await view.release()
  await act(async () => { await expect(dispatch({ entry: 'one' }, context)).rejects.toMatchObject({ code: 'action_unavailable' }) })
  expect(view.writes).toHaveLength(1)
})
