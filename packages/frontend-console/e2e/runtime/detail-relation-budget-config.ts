import { defineInstance } from '@workbasehq/core'
import { neutralConfig } from './config'

// One entity with 7 to-one refs/relations and no detail groups. The owner sees a ref on every
// lookup (heuristic: separate relations); the viewer's lookups mask it (relations stay inlined).
const base = neutralConfig(false)
export const lookupNames = Array.from({ length: 7 }, (_, index) => `lookup${index}`)
const lookupFields = { name: { type: 'string' as const, required: true }, group_id: { type: 'ref' as const, entity: 'groups' } }
export const detailRelationBudgetConfig = defineInstance({ ...base, languages: ['en', 'cs'], timeZone: 'Europe/Prague',
  entities: {
    ...base.entities,
    groups: { displayField: 'name', fields: { name: { type: 'string', required: true } } },
    ...Object.fromEntries(lookupNames.map(name => [name, { displayField: 'name', fields: lookupFields }])),
    jobs: { displayField: 'title', fields: { title: { type: 'string', required: true }, ...Object.fromEntries(lookupNames.map(name => [`${name}_id`, { type: 'ref', entity: name }])) },
      relations: Object.fromEntries(lookupNames.map(name => [name, { entity: name, field: `${name}_id` }])) },
  },
  permissions: {
    owner: { specimens: ['read'], groups: ['read'], jobs: ['read', 'create', 'update', 'delete'], ...Object.fromEntries(lookupNames.map(name => [name, ['read']])) },
    viewer: { specimens: ['read'], groups: [], jobs: ['read'], ...Object.fromEntries(lookupNames.map(name => [name, ['read']])) },
  },
  policies: {
    specimens: { owner: 'all', viewer: 'all' }, groups: { owner: 'all', viewer: 'all' }, jobs: { owner: 'all', viewer: 'all' },
    ...Object.fromEntries(lookupNames.map(name => [name, { owner: 'all', viewer: { where: {}, fields: ['name'] } }])),
  },
  ui: { entities: {} },
})
