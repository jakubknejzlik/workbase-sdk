import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { GeneratedCreateDialog, GeneratedCollectionCommandDialog } from '../../console-generated/src/write-screens'
import type { Model, Capabilities } from '../../console-generated/src/read'
import { RuntimeLocalization } from '../src/runtime-localization'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
const english = 'Enter the registered name. <b>Plain text.</b>'
const czech = 'Zadejte registrované jméno. <b>Prostý text.</b>'
async function mount(language: string, labels: Record<string, Record<string, string>>, command = false) {
  const model = { instance: 'help', revision: 1, entities: { specimens: {
    fields: { id: { type: 'string' }, name: { type: 'string' } }, relations: {}, columns: ['name'], routes: {},
    writeSchema: { type: 'object', properties: { name: { type: 'string', description: 'Schema fallback' } } },
  } }, commands: [{ name: 'specimens/check', permission: { entity: 'specimens', operation: 'update' },
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Command description fallback' } } } }], enumLabels: labels } as unknown as Model
  const caps = { revision: 1, entities: { specimens: { operations: ['read', 'create', 'update'], readable: ['id', 'name'], writable: ['name'] } }, commands: ['specimens/check'] } as Capabilities
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['console-model', 'org'], { model, capabilities: caps })
  const i18n = createInstance()
  await i18n.use(initReactI18next).init({ lng: language, fallbackLng: 'en', resources: { en: { translation: {} }, cs: { translation: {} } } })
  const props = { model, caps, orgId: 'org', entity: 'specimens', open: true, onOpenChange: vi.fn(), request: async () => ({ data: [], next_cursor: null }), write: vi.fn() }
  const view = render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><RuntimeLocalization orgId="org">{command
    ? <GeneratedCollectionCommandDialog {...props} name="specimens/check" />
    : <GeneratedCreateDialog {...props} />}</RuntimeLocalization></QueryClientProvider></I18nextProvider>)
  return { ...view, cleanup: () => { view.unmount(); client.clear() } }
}
it.each(['en', 'cs'])('entity help uses the authorized %s dictionary and describes its input', async language => {
  const view = await mount(language, { en: { fieldHelp_name_specimens: english }, cs: { fieldHelp_name_specimens: czech } })
  try {
    const help = screen.getByText(language === 'cs' ? czech : english)
    expect(help.querySelector('b')).toBeNull()
    expect(view.baseElement.querySelector('[data-write-field="name"] input')?.getAttribute('aria-describedby')).toBe(help.id)
    expect(screen.queryByText('Schema fallback')).toBeNull()
  } finally { view.cleanup() }
})
it.each<Record<string, Record<string, string>>>([{ en: { fieldHelp_name_specimens: english } }, {}])('missing Czech entity help renders no fallback or raw key (%j)', async labels => {
  const view = await mount('cs', labels)
  try {
    expect(view.baseElement.querySelector('.registry-form-help')).toBeNull()
    expect(view.baseElement.querySelector('[data-write-field="name"] input')?.getAttribute('aria-describedby')).toBeNull()
    expect(screen.queryByText(english)).toBeNull()
    expect(screen.queryByText(/fieldHelp_/)).toBeNull()
    expect(screen.queryByText('Schema fallback')).toBeNull()
  } finally { view.cleanup() }
})
it('command forms retain the raw schema description fallback even when entity help exists', async () => {
  const view = await mount('en', { en: { fieldHelp_name_specimens: english } }, true)
  try {
    const help = screen.getByText('Command description fallback')
    expect(view.baseElement.querySelector('[data-write-field="name"] input')?.getAttribute('aria-describedby')).toBe(help.id)
    expect(screen.queryByText(english)).toBeNull()
  } finally { view.cleanup() }
})
