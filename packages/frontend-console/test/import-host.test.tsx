import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider, useParams } from '@tanstack/react-router'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import i18next from 'i18next'
import type { ConsoleModelContract } from '@workbasehq/core/console-contract'
import { ReadPage } from '../src/read'
import { adaptConsoleModel } from '../src/api/runtime-model'
import { validateListSearch } from '../../console-generated/src/list-model'
import { fixture } from '../../console-generated/test/import-fixture'
import en from '../src/locales/en.json'

let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function HostRoute() { const params = useParams({ strict: false }) as { orgId: string; entity: string }; return <ReadPage {...params} /> }
it('U13 live router target stops old-org dispatch while navigation holds the previous ReadPage props', async () => {
  const { model, caps } = fixture()
  model.entities.worker.displayField = 'name'; model.entities.worker.columns = ['name']
  const document = { contractVersion: 2, console: null, model: { ...model, commands: [], workflows: [], enumLabels: {} }, capabilities: { ...caps, commands: [], resources: {}, organization: { role: 'admin' } } } as unknown as ConsoleModelContract
  const me = { role: 'admin', user: { id: 'synthetic-actor', email: 'actor@example.test' }, memberships: ['org-a', 'org-b'].map(organization_id => ({ organization_id, name: `Verified ${organization_id}`, role: 'admin' })) }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
  for (const org of ['org-a', 'org-b']) { client.setQueryData(['organization', org], me); client.setQueryData(['console-model', org], adaptConsoleModel(document)) }
  const writes: { body: unknown; org: string | undefined }[] = []
  let releaseCreate!: () => void, releaseNavigation!: () => void
  const navigationHold = new Promise<void>(resolve => { releaseNavigation = resolve })
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path.startsWith('/me')) return Response.json(me)
    if (path.endsWith('/console-model')) return Response.json(document)
    if (path === '/query') return Response.json({ data: [{ id: 'one', name: `List ${(options?.headers as Record<string, string>)?.['X-Organization-Id']}` }], next_cursor: null, total: 1 })
    if (path === '/api/worker' && options?.method === 'POST') {
      writes.push({ body: JSON.parse(String(options.body)), org: (options.headers as Record<string, string>)?.['X-Organization-Id'] })
      if (writes.length === 1) await new Promise<void>(resolve => { releaseCreate = resolve })
      return Response.json({ id: `saved-${writes.length}`, version: 1 }, { status: 201 })
    }
    throw new Error('Unexpected synthetic request: ' + path)
  }))
  const root = createRootRoute(), route = createRoute({ getParentRoute: () => root, path: '/o/$orgId/e/$entity', validateSearch: validateListSearch, component: HostRoute,
    beforeLoad: ({ params }) => params.orgId === 'org-b' ? navigationHold : undefined })
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/o/org-a/e/worker'] }) })
  await router.load()
  const i18n = i18next.createInstance(); await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, entity_worker: 'Workers', field_name: 'Name' } } } })
  const view = render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider></I18nextProvider>)
  cleanup = () => { view.unmount(); client.clear() }
  const user = userEvent.setup()
  await screen.findByText('List org-a')
  await user.click(screen.getByRole('button', { name: en.importAction }))
  expect(screen.getByRole('dialog').querySelector('[data-slot="dialog-header"]')!.textContent).toContain('Verified org-a')
  const file = new File(['name\nOLD_SCOPE_ONE\nOLD_SCOPE_TWO'], 'synthetic.csv', { type: 'text/csv' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('name\nOLD_SCOPE_ONE\nOLD_SCOPE_TWO').buffer })
  fireEvent.change(screen.getByLabelText(en.importFile), { target: { files: [file] } })
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate }))
  await screen.findByRole('button', { name: en.importReview }); await user.click(screen.getByRole('button', { name: en.importReview }))
  await user.click(screen.getByRole('button', { name: 'Import 2 records' })); await waitFor(() => expect(writes).toHaveLength(1))
  let navigation!: Promise<void>
  act(() => { navigation = router.navigate({ to: '/o/$orgId/e/$entity', params: { orgId: 'org-b', entity: 'worker' } }) })
  await waitFor(() => expect(router.latestLocation.pathname).toBe('/o/org-b/e/worker'))
  try {
    await act(async () => { releaseCreate(); await new Promise(resolve => setTimeout(resolve, 350)) })
    expect(writes).toEqual([{ body: { name: 'OLD_SCOPE_ONE' }, org: 'org-a' }])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/OLD_SCOPE_/)).toBeNull()
  } finally { await act(async () => { releaseNavigation(); await navigation }) }
  await screen.findByText('List org-b')
  expect(writes).toHaveLength(1); expect(screen.queryByText(/OLD_SCOPE_/)).toBeNull()
})
