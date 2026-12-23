import type { Capabilities, Model, ReadQuery } from '../src/read'
import { importDefinition, normalizeImport, autoMapping } from '../src/import-model'
import { parseCsv } from '../src/import-csv'
import type { ImportHost } from '../src/import-controller'
export const encoded = (text: string) => new TextEncoder().encode(text)
export function fixture() {
  const nullable = (schema: object) => ({ anyOf: [schema, { type: 'null' }] })
  const schema = { type: 'object', properties: {
    name: { type: 'string', minLength: 1, maxLength: 2000 }, code: nullable({ type: 'string', maxLength: 2000 }),
    amount: nullable({ type: 'integer', minimum: 0 }), approved: nullable({ type: 'boolean' }), status: nullable({ type: 'string', enum: ['active', 'inactive'] }),
    day: nullable({ type: 'string', format: 'date' }), due: nullable({ type: 'string', format: 'date-time' }), team_id: nullable({ type: 'string' }),
  }, required: ['name'] }
  const model: Model = { instance: 'synthetic-import', revision: 1, limits: { root: 100, children: 20, exists: 16, relations: 8 }, entities: {
    worker: { fields: { id: { type: 'string' }, version: { type: 'int' }, organization_id: { type: 'string', readOnly: true }, created_at: { type: 'datetime', readOnly: true }, name: { type: 'string', required: true }, code: { type: 'string' }, amount: { type: 'int' }, approved: { type: 'bool' }, status: { type: 'enum', values: ['active', 'inactive'] }, day: { type: 'date' }, due: { type: 'datetime' }, team_id: { type: 'ref', entity: 'team' }, user: { type: 'ref', entity: 'users', readOnly: true }, hidden: { type: 'string', ui: { hidden: true } }, calculated: { type: 'string', readOnly: true }, secret: { type: 'string', sensitive: true } }, columns: Object.keys(schema.properties), relations: {}, accountLink: { field: 'user', entity: 'users' }, writeSchema: schema, updateSchema: { ...schema, required: [] }, routes: { list: '', detail: '' } },
    team: { fields: { id: { type: 'string' }, name: { type: 'string' } }, columns: ['name'], relations: {}, routes: { list: '', detail: '' } },
  } }
  const caps: Capabilities = { revision: 1, entities: Object.fromEntries(Object.entries(model.entities).map(([name, entity]) => [name, { readable: Object.keys(entity.fields), writable: Object.keys(entity.fields), operations: ['read', 'create', 'update'] }])) }
  const definition = importDefinition(model, caps, 'worker')!
  const rows = (text: string, mode: 'create' | 'update' | 'mixed' = 'create') => { const file = parseCsv(encoded(text), ','); return normalizeImport(file, autoMapping(file, definition), definition, mode) }
  return { model, caps, definition, rows }
}
export function host(overrides: Partial<ImportHost> = {}) {
  let time = 0
  const starts: { time: number; query?: ReadQuery; path?: string; body?: unknown; key?: string }[] = []
  const defaults: ImportHost = {
    current: () => 'verified-scope', refresh: async () => 'verified-scope', now: () => time, wait: async ms => { time += ms },
    request: async query => { starts.push({ time, query }); const ids = (query.where!.id as { in: string[] }).in; return { data: ids.map(id => query.entity === 'team' ? { id } : { id, version: 1, name: 'Before', code: 'same' }), next_cursor: null } },
    write: async (path, _method, body, key) => { starts.push({ time, path, body, key }); return { id: path.split('/').at(-1) === 'worker' ? crypto.randomUUID() : path.split('/').at(-1) } },
  }
  return { host: { ...defaults, ...overrides }, starts, now: () => time }
}
