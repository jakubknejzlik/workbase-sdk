import '@workbasehq/plugins/local-auth/better-auth-als-preseed'
import { createApp, defineInstance, type RuntimeEnv } from '@workbasehq/core'
import { detailInformationConfig as base } from './detail-information-config'

// Fixture-only entity: real catalog/projection/RegistryForm path, no DOM injection.
const longFields = Array.from({ length: 32 }, (_, index) => `entry_${index + 1}`)
const longLabels = (locale: 'en' | 'cs') => Object.fromEntries(longFields.map((field, index) =>
  [`field_${field}_long_records`, locale === 'cs' ? `Doplňující registrační údaj ${index + 1}` : `Additional registration field ${index + 1}`]))
export const config = defineInstance({ ...base,
  enumLabels: {
    en: { ...base.enumLabels?.en, ...longLabels('en'), entity_long_records: 'Long records', entitySingular_long_records: 'Long record', field_name_long_records: 'Record name', section_c7_details: 'Registration details', fieldHelp_note_specimens: 'Keep the original registration details. <b>Text, not HTML.</b>' },
    cs: { ...base.enumLabels?.cs, ...longLabels('cs'), entity_long_records: 'Dlouhé záznamy', entitySingular_long_records: 'Dlouhý záznam', field_name_long_records: 'Název záznamu', section_c7_details: 'Registrační údaje', fieldHelp_note_specimens: 'Zachovejte původní registrační údaje. <b>Text, nikoli HTML.</b>' },
  },
  permissions: { ...base.permissions, owner: { ...base.permissions.owner, long_records: ['read', 'create', 'update', 'delete'] } },
  policies: { ...base.policies, long_records: { owner: 'all' } },
  entities: { ...base.entities, long_records: { displayField: 'name', fields: {
    name: { type: 'string', required: true },
    ...Object.fromEntries(longFields.map(field => [field, { type: 'string' as const, ...(field === 'entry_1' ? { required: true } : {}), ui: { span: 'full' as const } }])),
  } }, specimens: { ...base.entities.specimens,
    fields: { ...base.entities.specimens.fields, quantity: { ...base.entities.specimens.fields.quantity, ui: { span: 'half' } } },
  } },
  ui: { ...base.ui, entities: { ...base.ui?.entities, long_records: {
    list: { columns: ['name'] },
    form: { create: { fields: ['name', ...longFields] }, edit: { fields: ['name', ...longFields] } },
    sections: [{ id: 'c7_details', label: 'section_c7_details', fields: ['entry_1'], collapsed: true }],
    detail: { fields: ['name'] },
  }, specimens: {
    ...base.ui?.entities?.specimens,
    form: { create: { fields: ['name', 'quantity', 'note'] }, edit: { fields: ['name', 'quantity', 'note'] } },
    sections: [{ id: 'contact', label: 'entitySingular_specimens', fields: ['name', 'quantity'] },
      { id: 'registration', label: 'field_note_specimens', fields: ['note'] }],
  } } },
})
let app: ReturnType<typeof createApp> | undefined
export default { async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
  app ??= createApp(config, env)
  return app.fetch(request, env, ctx)
} }
