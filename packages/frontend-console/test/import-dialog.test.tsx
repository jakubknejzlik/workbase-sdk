import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { GeneratedImport } from '../../console-generated/src/import-dialog'
import { fixture } from '../../console-generated/test/import-fixture'
import type { ReadQuery } from '../../console-generated/src/read'
import { api, ApiError } from '../src/api/client'
import en from '../src/locales/en.json'
import cs from '../src/locales/cs.json'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function mount(locale = 'en', overrides: Record<string, any> = {}) {
  const { model, caps } = fixture()
  const i18n = i18next.createInstance(); await i18n.use(initReactI18next).init({ lng: locale, resources: { en: { translation: { ...en, entity_worker: 'Workers', field_name: 'Name' } }, cs: { translation: { ...cs, entity_worker: 'Pracovníci', field_name: 'Jméno' } } } })
  const writes = vi.fn(async (_path: string, _method: string, _body?: unknown, _key?: string, _metadata?: unknown) => ({ id: 'new-id' })), refresh = vi.fn(async () => 'scope-A')
  let scope: string | undefined = 'scope-A'
  const props = { model, caps, entity: 'worker', orgId: 'org-a', authority: { current: () => scope, refresh },
    request: vi.fn(async (query: ReadQuery) => ({ data: ((query.where?.id as { in: string[] })?.in ?? []).map(id => ({ id, version: 1, name: 'Before' })), next_cursor: null })), write: writes, settled: vi.fn(), ...overrides }
  const view = render(<I18nextProvider i18n={i18n}><GeneratedImport {...props} /></I18nextProvider>)
  return { ...view, props, writes, refresh, setScope: (next: string | undefined) => { scope = next; view.rerender(<I18nextProvider i18n={i18n}><GeneratedImport {...props} /></I18nextProvider>) } }
}
function upload(text: string) {
  const file = new File([text], 'synthetic.csv', { type: 'text/csv' })
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(text).buffer })
  fireEvent.change(screen.getByLabelText(en.importFile), { target: { files: [file] } })
}
it.each(['en', 'cs'])('U16 %s shared FormDialog has a real file input, dynamic title, footer and return focus', async locale => {
  await mount(locale)
  const user = userEvent.setup(), copy = locale === 'cs' ? cs : en
  const trigger = screen.getByRole('button', { name: copy.importAction }); await user.click(trigger)
  const dialog = screen.getByRole('dialog', { name: (locale === 'cs' ? 'Importovat: Pracovníci' : 'Import Workers') + ' · ' + copy.importStep_choose })
  expect(dialog.classList.contains('wb-bounded-dialog')).toBe(true)
  expect(dialog.querySelector('[data-slot="dialog-header"]')).toBeTruthy(); expect(dialog.querySelector('[data-slot="form-dialog-body"] [data-slot="mutation-footer"]')).toBeTruthy()
  expect(dialog.tagName).not.toBe('DIALOG'); expect(document.activeElement).toBe(screen.getByLabelText(copy.importMode))
  await user.keyboard('{Escape}'); await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(trigger)
})
it('U16 file/map/preview/confirm sends only after explicit confirmation and renders source HTML as text', async () => {
  const { writes, refresh, props } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction }))
  upload('name\n<img src=x onerror=alert(1)>')
  await screen.findByText(en.importMappingHelp)
  expect(document.querySelector('img')).toBeNull()
  await user.click(screen.getByRole('button', { name: en.importValidate }))
  await screen.findByRole('button', { name: en.importReview })
  expect(writes).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: en.importReview })); expect(writes).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Import 1 records' }))
  await waitFor(() => expect(writes).toHaveBeenCalledOnce())
  expect(writes.mock.calls[0]).toEqual(['/api/worker', 'POST', { name: '<img src=x onerror=alert(1)>' }, expect.any(String), { correlationId: expect.any(String), signal: expect.any(AbortSignal) }])
  await screen.findByText(en.importPhase_completed)
  expect(refresh).toHaveBeenCalledOnce(); expect(props.settled).toHaveBeenCalledOnce(); expect(document.querySelector('img')).toBeNull()
})
it('U05/U16 protected source columns block all requests even when explicitly ignored', async () => {
  const { writes, props } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction }))
  upload('name,organization_id\nNew,foreign')
  await screen.findByText(en.importMappingHelp)
  await user.selectOptions(screen.getByLabelText('organization_id'), '')
  await user.click(screen.getByRole('button', { name: en.importValidate }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', en.importError_forbidden_field)
  expect(writes).not.toHaveBeenCalled(); expect(props.request).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: en.importReview })).toBeNull()
})
it('U02 global parser errors expose the physical CSV line without making requests', async () => {
  const { writes, props } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name,code\nx')
  expect((await screen.findByRole('alert')).textContent).toContain('CSV line 2')
  expect(writes).not.toHaveBeenCalled(); expect(props.request).not.toHaveBeenCalled()
})
it('U14/U16 skip invalid is explicit, excludes only invalid rows and reports the total', async () => {
  const { writes } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name,amount\nGood,2\nBad,not-number')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate }))
  const review = await screen.findByRole('button', { name: en.importReview })
  expect((review as HTMLButtonElement).disabled).toBe(true)
  await user.click(screen.getByRole('checkbox', { name: 'Skip 1 invalid records' })); await user.click(review)
  await user.click(screen.getByRole('button', { name: 'Import 1 records' })); await screen.findByText(en.importPhase_completed)
  expect(writes).toHaveBeenCalledOnce(); expect(writes.mock.calls[0][2]).toEqual({ name: 'Good', amount: 2 })
  expect(screen.getByRole('list', { name: en.importRows }).children).toHaveLength(2)
  for (const row of screen.getByRole('list', { name: en.importRows }).children) expect(row.textContent).toMatch(/Record [12], CSV line [23]/)
  expect(screen.getByText(/Skipped by user/)).toBeTruthy()
  const result = screen.getAllByRole('status').find(node => node.textContent!.startsWith('Created '))!.textContent!
  expect([...result.matchAll(/\d+/g)].reduce((sum, match) => sum + Number(match[0]), 0)).toBe(2)
})
it('U16 editing mode after preview discards the old plan and confirmation', async () => {
  const { writes } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name\nOld draft')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate }))
  await screen.findByRole('button', { name: en.importReview }); await user.click(screen.getByRole('button', { name: en.importBack }))
  await user.selectOptions(screen.getByLabelText(en.importMode), 'update')
  await user.click(screen.getByRole('button', { name: en.importValidate }))
  await screen.findByRole('button', { name: en.importReview }); expect((screen.getByRole('button', { name: en.importReview }) as HTMLButtonElement).disabled).toBe(true)
  expect(writes).not.toHaveBeenCalled(); expect(screen.getByText('Name: "Old draft"')).toBeTruthy()
})
it('U13/U16 actor/org/authority invalidation clears CSV, preview and results synchronously', async () => {
  const { writes, setScope } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name\nOLD_SCOPE_CANARY')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate })); await screen.findByRole('button', { name: en.importReview })
  act(() => setScope('scope-B'))
  expect(screen.queryByText(/OLD_SCOPE_CANARY/)).toBeNull()
  expect(screen.getByLabelText(en.importFile)).toBeTruthy(); expect(writes).not.toHaveBeenCalled()
  act(() => setScope(undefined)); expect(screen.queryByRole('dialog')).toBeNull()
  expect((screen.getByRole('button', { name: en.importAction }) as HTMLButtonElement).disabled).toBe(true)
})
it('U16 replacing a file and changing mapping invalidate the old preview and freeze only the new payload', async () => {
  const { writes } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name,code\nOld,old-code')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate })); await screen.findByRole('button', { name: en.importReview })
  await user.click(screen.getByRole('button', { name: en.importBack })); upload('name,code\nNew,new-code')
  await screen.findByText('1: New · new-code')
  await user.selectOptions(screen.getByLabelText('code'), '')
  await user.click(screen.getByRole('button', { name: en.importValidate })); await screen.findByRole('button', { name: en.importReview })
  expect(screen.queryByText(/old-code/)).toBeNull(); expect(writes).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: en.importReview })); await user.click(screen.getByRole('button', { name: 'Import 1 records' }))
  await screen.findByText(en.importPhase_completed)
  expect(writes).toHaveBeenCalledOnce(); expect(writes.mock.calls[0][2]).toEqual({ name: 'New' })
})
it('U13/U16 an authority change before validation cannot bind the old draft to the new scope', async () => {
  const { writes, props } = await mount(), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); await user.selectOptions(screen.getByLabelText(en.importMode), 'update')
  upload('id,name\none,OLD_AUTHORITY_DRAFT'); await screen.findByText(en.importMappingHelp)
  // Change the live host authority before React has delivered its next props.
  props.authority.current = () => 'different-scope'
  await user.click(screen.getByRole('button', { name: en.importValidate }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(props.request).not.toHaveBeenCalled(); expect(writes).not.toHaveBeenCalled()
})
it('U16 closing during read preflight discards the draft and ignores its delayed response', async () => {
  let release!: (value: any) => void
  const request = vi.fn(() => new Promise(resolve => { release = resolve }))
  const { writes } = await mount('en', { request }), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); await user.selectOptions(screen.getByLabelText(en.importMode), 'update')
  upload('id,name\none,PREVIEW_DRAFT'); await screen.findByText(en.importMappingHelp)
  await user.click(screen.getByRole('button', { name: en.importValidate })); await waitFor(() => expect(request).toHaveBeenCalledOnce())
  await user.click(screen.getByRole('button', { name: en.cancel }))
  await user.click(screen.getByRole('button', { name: en.importDiscard }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => release({ data: [{ id: 'one', version: 1, name: 'Before' }], next_cursor: null }))
  expect(writes).not.toHaveBeenCalled(); expect(request).toHaveBeenCalledOnce(); expect(screen.queryByText(/PREVIEW_DRAFT/)).toBeNull()
})
it('U13 routine authority recheck blocks controls while preserving the same-scope draft', async () => {
  let pending = false
  const { setScope, writes } = await mount('en', { authority: { current: () => 'scope-A', refresh: async () => 'scope-A', pending: () => pending } }), user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name\nRetained draft'); await screen.findByText(en.importMappingHelp)
  pending = true; act(() => setScope('scope-A'))
  expect(screen.getByRole('dialog')).toBeTruthy(); expect((screen.getByRole('button', { name: en.importValidate }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('1: Retained draft')).toBeTruthy()
  pending = false; act(() => setScope('scope-A'))
  expect((screen.getByRole('button', { name: en.importValidate }) as HTMLButtonElement).disabled).toBe(false); expect(writes).not.toHaveBeenCalled()
})
it('U05 ineligible/read-only/commandsOnly has no import control', async () => {
  const { caps } = fixture(); caps.entities.worker.operations = ['read']
  const first = await mount('en', { caps }); expect(screen.queryByRole('button', { name: en.importAction })).toBeNull(); first.unmount()
  const { model } = fixture(); model.entities.worker.commandsOnly = true
  await mount('en', { model }); expect(screen.queryByRole('button', { name: en.importAction })).toBeNull()
})
it('transport preserves host credentials, original version/key, AbortSignal, correlation and Retry-After', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: 'slow_down', secret: 'never render' }), { status: 429, headers: { 'Retry-After': '7' } }))
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  await expect(api('/api/worker', { method: 'POST', body: { name: 'New' }, orgId: 'org-a', idempotencyKey: 'key-1', correlationId: 'run-row-1', signal })).rejects.toMatchObject({ status: 429, retryAfter: '7' })
  const [, options] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
  expect(options).toMatchObject({ credentials: 'same-origin', signal, body: JSON.stringify({ name: 'New' }), headers: { 'X-Organization-Id': 'org-a', 'Idempotency-Key': 'key-1', 'X-Correlation-Id': 'run-row-1' } })
  expect(new ApiError(409, 'version_conflict').code).toBe('version_conflict')
})

it.each(['en', 'cs'])('C7 F01 verified organization ID is visible in file and mapping headers (%s)', async locale => {
  const { props } = await mount(locale), user = userEvent.setup(), copy = locale === 'cs' ? cs : en
  await user.click(screen.getByRole('button', { name: copy.importAction }))
  const header = screen.getByRole('dialog').querySelector('[data-slot="dialog-header"]')!
  expect(header.textContent).toContain('org-a')
  expect(props.authority.current()).toBe('scope-A')
  const file = new File(['name\nNew'], 'synthetic.csv'); Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('name\nNew').buffer })
  fireEvent.change(screen.getByLabelText(copy.importFile), { target: { files: [file] } })
  await screen.findByText(copy.importMappingHelp)
  expect(header.textContent).toContain('org-a')
  expect(screen.getAllByRole('combobox').some(control => /org/i.test(control.getAttribute('aria-label') ?? ''))).toBe(false)
})
it.each(['en', 'cs'])('C7 F03 template has adjacent localized ID/version help and zero network (%s)', async locale => {
  const { props, writes, refresh } = await mount(locale), user = userEvent.setup(), copy = locale === 'cs' ? cs : en
  const objectUrl = vi.fn(() => 'blob:template'); vi.stubGlobal('URL', class extends URL { static createObjectURL = objectUrl; static revokeObjectURL = vi.fn() })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  await user.click(screen.getByRole('button', { name: copy.importAction }))
  const button = screen.getByRole('button', { name: copy.importTemplate })
  const help = screen.getByText(locale === 'cs' ? 'Prázdné ID vytvoří nový záznam; existující ID aktualizuje záznam. Verze je volitelná.' : 'Empty ID creates a record; existing ID updates a record. Version is optional.')
  expect(button.getAttribute('aria-describedby')?.split(' ')).toContain(help.id)
  await user.click(button)
  expect(objectUrl).toHaveBeenCalledOnce(); expect(fetcher).not.toHaveBeenCalled(); expect(props.request).not.toHaveBeenCalled(); expect(writes).not.toHaveBeenCalled(); expect(refresh).not.toHaveBeenCalled()
})
it.each(['en', 'cs'])('C7 F06 X02 localized error summary focuses first error and links to record/field across pages (%s)', async locale => {
  await mount(locale); const user = userEvent.setup(), copy = locale === 'cs' ? cs : en
  await user.click(screen.getByRole('button', { name: copy.importAction }))
  const fileText = 'name,amount\n' + Array.from({ length: 60 }, (_, i) => `row-${i},${i === 30 || i === 55 ? 'bad' : '2'}`).join('\n')
  const file = new File([fileText], 'errors.csv'); Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(fileText).buffer })
  fireEvent.change(screen.getByLabelText(copy.importFile), { target: { files: [file] } })
  await screen.findByText(copy.importMappingHelp); await user.click(screen.getByRole('button', { name: copy.importValidate }))
  const summary = await screen.findByRole('region', { name: locale === 'cs' ? 'Chyby importu' : 'Import errors' })
  const links = Array.from(summary.querySelectorAll('a'))
  expect(links).toHaveLength(2); expect(links[0].textContent).toContain('31'); expect(links[0].textContent).toContain('amount')
  await waitFor(() => {
    const target = document.getElementById(links[0].hash.slice(1))
    expect(target).toBeTruthy(); expect(document.activeElement).toBe(target)
  })
  const first = document.getElementById(links[0].hash.slice(1))!
  expect(summary.tabIndex).toBe(-1)
  expect(first.closest('[data-import-row]')?.getAttribute('data-import-row')).toBe('31')
  expect(first.textContent).toContain(copy.importError_number); expect(first.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  await user.click(links[1])
  const second = document.getElementById(links[1].hash.slice(1))!
  expect(document.activeElement).toBe(second); expect(second.closest('[data-import-row]')?.getAttribute('data-import-row')).toBe('56')
  expect(screen.getByRole('dialog').getAttribute('aria-labelledby')).toBeTruthy()
  expect(screen.getByRole('dialog', { name: `${locale === 'cs' ? 'Importovat: Pracovníci' : 'Import Workers'} · ${copy.importStep_preview}` })).toBeTruthy()
  expect(screen.getAllByRole('status').some(status => status.getAttribute('aria-live') === 'polite')).toBe(true)
})
it('C7 F08 result counts partition every visible running paused and stopped state including in-flight and pending', async () => {
  let reject!: (reason: unknown) => void
  const write = vi.fn(() => new Promise((_resolve, no) => { reject = no }))
  await mount('en', { write }); const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name\nOne\nTwo\nThree')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate })); await screen.findByRole('button', { name: en.importReview })
  await user.click(screen.getByRole('button', { name: en.importReview })); await user.click(screen.getByRole('button', { name: 'Import 3 records' }))
  await waitFor(() => expect(write).toHaveBeenCalledOnce())
  function breakdown() {
    const text = screen.getAllByRole('status').find(node => node.textContent!.startsWith('Created '))!.textContent!
    const numbers = [...text.matchAll(/\d+/g)].map(match => Number(match[0])); expect(numbers.reduce((a, b) => a + b, 0)).toBe(3)
    return text
  }
  try {
    expect(breakdown()).toContain('Queued 2 · In flight 1')
    await act(async () => reject(new TypeError('lost')))
    await screen.findByText(en.importPhase_paused)
    expect(breakdown()).toContain('Queued 2 · In flight 0'); expect(breakdown()).toContain('Unverified 1')
    await user.click(screen.getByRole('button', { name: en.importStop })); await screen.findByText(en.importPhase_stopped)
    expect(breakdown()).toContain('Not attempted 2')
  } finally { await act(async () => reject(new TypeError('settle test request'))) }
})
it.each(['stopped', 'paused'] as const)('U16 the list refresh after a %s import leaves focus on the control the user reached', async outcome => {
  let finishWrite!: () => void, finishRefresh!: () => void
  const write = vi.fn(() => new Promise((resolve, reject) => { finishWrite = () => outcome === 'stopped' ? resolve({ id: 'new-id' }) : reject(new TypeError('lost')) }))
  const settled = vi.fn(() => new Promise<void>(resolve => { finishRefresh = resolve }))
  await mount('en', { write, settled }); const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); upload('name\nOne\nTwo')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate })); await user.click(await screen.findByRole('button', { name: en.importReview }))
  await user.click(screen.getByRole('button', { name: 'Import 2 records' })); await waitFor(() => expect(write).toHaveBeenCalledOnce())
  if (outcome === 'stopped') await user.click(screen.getByRole('button', { name: en.importStop }))
  await act(async () => finishWrite())
  const heading = await screen.findByText(en[`importPhase_${outcome}`]); expect(document.activeElement).toBe(heading)
  await waitFor(() => expect(settled).toHaveBeenCalledOnce())
  const close = document.querySelector<HTMLButtonElement>('[data-slot="mutation-footer"] button')!
  act(() => close.focus()); await act(async () => finishRefresh())
  await waitFor(() => expect((screen.getByRole('button', { name: en.importDownload }) as HTMLButtonElement).disabled).toBe(false))
  expect(document.activeElement).toBe(close)
})
it('C7 F07 observed-match acknowledgment control records user review without another write', async () => {
  let version = 1
  const write = vi.fn(async () => { throw new TypeError('lost') }), request = vi.fn(async () => ({ data: [{ id: 'one', version, name: version === 1 ? 'Before' : 'After' }], next_cursor: null }))
  await mount('en', { write, request }); const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: en.importAction })); await user.selectOptions(screen.getByLabelText(en.importMode), 'update'); upload('id,name\none,After')
  await screen.findByText(en.importMappingHelp); await user.click(screen.getByRole('button', { name: en.importValidate })); await screen.findByRole('button', { name: en.importReview }); await user.click(screen.getByRole('button', { name: en.importReview })); await user.click(screen.getByRole('button', { name: 'Import 1 records' }))
  await screen.findByText(en.importPhase_paused); version = 2
  await waitFor(() => expect((screen.getByRole('button', { name: en.importRetry }) as HTMLButtonElement).disabled).toBe(false))
  await user.click(screen.getByRole('button', { name: en.importRetry }))
  const acknowledge = await screen.findByRole('button', { name: 'Accept current values as reviewed' }, { timeout: 3000 })
  const reads = request.mock.calls.length
  await user.click(acknowledge)
  expect(screen.getByText(/Reviewed by user 1/)).toBeTruthy(); expect(screen.getByText(/Created 0 · Updated 0/)).toBeTruthy()
  expect(write).toHaveBeenCalledOnce(); expect(request).toHaveBeenCalledTimes(reads)
})
it.each(['en', 'cs'])('C7 F01 organization name is used only when supplied by the verified host context (%s)', async locale => {
  const copy = locale === 'cs' ? cs : en, user = userEvent.setup()
  const { props } = await mount(locale, { authority: { current: () => 'scope-A', refresh: async () => 'scope-A', organization: () => ({ id: 'org-a', name: 'Verified workspace' }) } })
  await user.click(screen.getByRole('button', { name: copy.importAction }))
  expect(screen.getByRole('dialog').querySelector('[data-slot="dialog-header"]')!.textContent).toContain('Verified workspace')
  expect(props.request).not.toHaveBeenCalled()
})
