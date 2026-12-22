import { formValidator } from '../../ui/src/form/validation'
import type { Capabilities, Field, Model } from './read'
import { writeSchema } from './write'
import { accessEntities } from '../../core/src/system-entities'
import { IMPORT_LIMITS, ImportError, unsafeKey, type CsvFile } from './import-csv'

export type ImportMode = 'create' | 'update' | 'mixed'
export interface ImportField { name: string; label: string; field: Field; create?: Record<string, any>; update?: Record<string, any>; required: boolean }
export interface ImportDefinition { entity: string; fields: ImportField[]; modes: ImportMode[]; forbidden: string[]; schemas: { create: Record<string, any>; update: Record<string, any> } }
const metadata = ['organization_id', 'created_at', 'updated_at']
export function importDefinition(model: Model, caps: Capabilities, entity: string, label: (name: string) => string = name => name): ImportDefinition | undefined {
  const definition = model.entities[entity], grant = caps.entities[entity]
  if (!definition || definition.commandsOnly || accessEntities.includes(entity) || entity.startsWith('_') || !grant?.operations.includes('read') || !grant.readable.includes('id')) return
  const create = writeSchema(model, entity, caps), update = writeSchema(model, entity, caps, 'edit')
  const safe = (name: string, field: Field) => !unsafeKey(name) && !['id', 'version', ...metadata].includes(name)
    && !field.readOnly && !field.sensitive && !field.ui?.hidden && definition.accountLink?.field !== name
    && grant.writable.includes(name) && grant.readable.includes(name)
    && ['string', 'text', 'int', 'float', 'number', 'bool', 'enum', 'date', 'datetime', 'ref'].includes(field.type)
    && (field.type !== 'ref' || !!field.entity && !accessEntities.includes(field.entity) && caps.entities[field.entity]?.operations.includes('read') && caps.entities[field.entity].readable.includes('id'))
  const fields: ImportField[] = Object.entries(definition.fields).filter(([name, field]) => safe(name, field)).map(([name, field]) => ({ name, label: label(name), field,
    create: Object.hasOwn(create.properties, name) ? create.properties[name] : undefined,
    update: Object.hasOwn(update.properties, name) ? update.properties[name] : undefined,
    required: create.required.includes(name),
  })).filter(field => field.create || field.update)
  const canCreate = grant.operations.includes('create') && fields.some(field => field.create) && create.required.every((name: string) => fields.some(field => field.name === name && field.create))
  const canUpdate = grant.operations.includes('update') && grant.readable.includes('version') && fields.some(field => field.update)
  const modes: ImportMode[] = [...(canCreate ? ['create' as const] : []), ...(canUpdate ? ['update' as const] : []), ...(canCreate && canUpdate ? ['mixed' as const] : [])]
  const excluded = [...new Set([...Object.keys(definition.fields), ...Object.keys(definition.writeSchema?.properties ?? {}), ...Object.keys(definition.updateSchema?.properties ?? {})])].filter(name => !['id', 'version'].includes(name) && !fields.some(field => field.name === name))
  return modes.length ? { entity, fields, modes, schemas: { create, update }, forbidden: [...new Set([...metadata, ...excluded, ...excluded.map(label)])] } : undefined
}
export function importFingerprint(model: Model, caps: Capabilities, orgId: string, entity: string, actor: string) {
  return JSON.stringify([model.instance, actor, orgId, entity, model.revision, caps, model.entities])
}
/** null = unresolved; empty string = explicitly ignored. */
export type ImportMapping = (string | null)[]
export function autoMapping(file: CsvFile, definition: ImportDefinition): ImportMapping {
  return file.headers.map(header => {
    if (['id', 'version'].includes(header)) return header
    const exact = definition.fields.find(field => field.name === header)
    if (exact) return exact.name
    const labels = definition.fields.filter(field => field.label.normalize('NFC') === header)
    return labels.length === 1 ? labels[0].name : null
  })
}
export function validateMapping(file: CsvFile, mapping: ImportMapping, definition: ImportDefinition) {
  if (file.headers.some((name, index) => ['id', 'version'].includes(name) && mapping[index] !== name)) throw new ImportError('forbidden_field')
  if (mapping.length !== file.headers.length || mapping.some(target => target === null)) throw new ImportError('mapping')
  const targets = mapping.filter(Boolean)
  if (new Set(targets).size !== targets.length) throw new ImportError('duplicate_mapping')
  if (file.headers.some(name => definition.forbidden.includes(name) || unsafeKey(name)) || targets.some(name => unsafeKey(name!) || !['id', 'version'].includes(name!) && !definition.fields.some(field => field.name === name))) throw new ImportError('forbidden_field')
}
export interface ImportIssue { code: string; field?: string }
export type RowState = 'invalid' | 'excluded' | 'unchanged' | 'pending' | 'sending' | 'succeeded' | 'rejected' | 'unknown' | 'not_attempted' | 'reviewed_observed'
export interface ImportAttempt {
  ordinal: number; correlationId: string; startedAt: number; finishedAt?: number
  outcome: 'sending' | 'succeeded' | 'rejected' | 'unknown' | 'rate_limited'
  httpStatus?: number; errorCode?: string; confirmedId?: string; confirmedVersion?: number
}
export interface ImportRow {
  recordNumber: number; lineStart: number; operation: 'create' | 'update'; id?: string; suppliedVersion?: number; expectedVersion?: number
  values: Record<string, any>; before: Record<string, any>; issues: ImportIssue[]; state: RowState
  payloadHash?: string; attemptHistory?: ImportAttempt[]; createKey?: string; unresolvedAttempt?: boolean; attempts: number; correlation?: string; errorCode?: string; resolution?: 'retryable_original' | 'observed_match' | 'needs_review'
}
function nonNull(schema: Record<string, any>) { return schema.anyOf?.find((item: any) => item.type !== 'null') ?? schema }
export function importValue(cell: string, descriptor: ImportField, operation: 'create' | 'update'): unknown {
  const schema = descriptor[operation]
  if (!schema) throw new ImportError('field_operation')
  if (cell === '') return undefined
  const spec = nonNull(schema), type = descriptor.field.type
  if (type === 'ref' && /^\s|\s$/u.test(cell)) throw new ImportError('identifier_whitespace')
  if (cell === '\\N') {
    if (schema.type === 'null' || schema.type?.includes?.('null') || schema.anyOf?.some((item: any) => item.type === 'null')) return null
    throw new ImportError('null_value')
  }
  let value: string | number | boolean = cell === '\\\\N' ? '\\N' : cell
  if (['int', 'float', 'number'].includes(type)) {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cell)) throw new ImportError('number')
    value = Number(cell)
    if (!Number.isFinite(value) || type === 'int' && !Number.isSafeInteger(value)) throw new ImportError('number')
    if (spec.minimum !== undefined && value < spec.minimum || spec.maximum !== undefined && value > spec.maximum) throw new ImportError('number')
  } else if (type === 'bool') {
    if (cell !== 'true' && cell !== 'false') throw new ImportError('boolean')
    value = cell === 'true'
  } else {
    if (spec.minLength !== undefined && [...value].length < spec.minLength || spec.maxLength !== undefined && [...value].length > spec.maxLength) throw new ImportError('length')
    if (spec.pattern && !new RegExp(spec.pattern, 'u').test(value)) throw new ImportError('format')
    if (type === 'date' || type === 'datetime') {
      const date = cell.slice(0, 10), parsed = new Date(type === 'date' ? cell + 'T00:00:00Z' : cell)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date || type === 'date' && cell !== date || type === 'datetime' && !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/.test(cell)) throw new ImportError('date')
    }
  }
  if ((spec.enum && !spec.enum.includes(value)) || type === 'enum' && !descriptor.field.values?.includes(String(value))) throw new ImportError('enum')
  return value
}
export function normalizeImport(file: CsvFile, mapping: ImportMapping, definition: ImportDefinition, mode: ImportMode): ImportRow[] {
  validateMapping(file, mapping, definition)
  if (!definition.modes.includes(mode)) throw new ImportError('mode')
  const rows = file.records.map(record => {
    const get = (name: string) => record.cells[mapping.indexOf(name)] ?? ''
    const id = get('id'), version = get('version')
    const operation = mode === 'update' || mode === 'mixed' && id !== '' ? 'update' : 'create'
    const row: ImportRow = { recordNumber: record.recordNumber, lineStart: record.lineStart, operation, id: id || undefined, values: {}, before: {}, issues: [], state: 'pending', attempts: 0 }
    if (record.cells.every(cell => cell === '')) row.issues.push({ code: 'empty_record' })
    if (operation === 'create' && (id || version) || operation === 'update' && (!id || id.length > 2000)) row.issues.push({ code: 'id' })
    if (/^\s|\s$/u.test(id)) row.issues.push({ code: 'identifier_whitespace', field: 'id' })
    if (version) {
      if (!/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version))) row.issues.push({ code: 'version' })
      else row.suppliedVersion = Number(version)
    }
    mapping.forEach((name, index) => {
      if (!name || name === 'id' || name === 'version') return
      const field = definition.fields.find(field => field.name === name)!
      try {
        if (record.cells[index] === '' || record.cells[index] === undefined) return
        const value = importValue(record.cells[index], field, operation)
        if (value !== undefined) row.values[name] = value
      } catch (error) { row.issues.push({ code: error instanceof ImportError ? error.code : 'format', field: name }) }
    })
    if (operation === 'create') for (const field of definition.fields) if (field.required && !Object.hasOwn(row.values, field.name) && field.create?.default === undefined) row.issues.push({ code: 'required', field: field.name })
    // Use the form's operation validator after CSV conversion. Updates validate only
    // submitted fields, just like partial RegistryForm; parsed defaults never enter values.
    const names = definition.fields.filter(field => field[operation] && (operation === 'create' || Object.hasOwn(row.values, field.name))).map(field => field.name)
    const project = (schema: Record<string, any>): Record<string, any> => ({ ...schema,
      ...(schema.properties ? { properties: Object.fromEntries(Object.entries(schema.properties).filter(([name]) => names.includes(name))) } : {}),
      ...(schema.required ? { required: schema.required.filter((name: string) => names.includes(name)) } : {}),
      ...(schema.allOf ? { allOf: schema.allOf.map(project) } : {}),
      ...(schema.then ? { then: project(schema.then) } : {}), ...(schema.else ? { else: project(schema.else) } : {}),
    })
    try {
      const schema = project({ ...definition.schemas[operation], properties: Object.fromEntries(definition.fields.filter(field => field[operation]).map(field => [field.name, field[operation]])) })
      const result = formValidator(schema).safeParse(row.values)
      if (!result.success) for (const issue of result.error.issues) {
        const field = typeof issue.path[0] === 'string' && names.includes(issue.path[0]) ? issue.path[0] : undefined
        if (!row.issues.some(existing => existing.field === field)) row.issues.push({ code: 'schema', ...(field ? { field } : {}) })
      }
    } catch { row.issues.push({ code: 'schema' }) }
    if (new TextEncoder().encode(JSON.stringify(row.values)).byteLength > IMPORT_LIMITS.rowBytes) throw new ImportError('row_bytes', record.lineStart)
    return row
  })
  const duplicates = new Map<string, ImportRow[]>()
  for (const row of rows) {
    const key = row.operation === 'update' ? `id:${row.id}` : `create:${JSON.stringify(Object.entries(row.values).sort(([a], [b]) => a.localeCompare(b)))}`
    duplicates.set(key, [...(duplicates.get(key) ?? []), row])
  }
  for (const group of duplicates.values()) if (group.length > 1) for (const row of group) row.issues.push({ code: row.operation === 'update' ? 'duplicate_id' : 'duplicate_create' })
  return rows.map(row => ({ ...row, state: row.issues.length ? 'invalid' : 'pending' }))
}
export function importCounts(rows: readonly ImportRow[]) {
  return Object.fromEntries((['invalid', 'excluded', 'unchanged', 'pending', 'sending', 'succeeded', 'rejected', 'unknown', 'not_attempted', 'reviewed_observed'] as const).map(state => [state, rows.filter(row => row.state === state).length])) as Record<RowState, number>
}
