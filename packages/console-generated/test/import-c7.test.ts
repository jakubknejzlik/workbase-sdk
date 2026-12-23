import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { ImportController } from '../src/import-controller'
import { IMPORT_LIMITS, parseCsv } from '../src/import-csv'
import * as csv from '../src/import-csv'
import { autoMapping, importDefinition, normalizeImport } from '../src/import-model'
import { formValidator } from '../../ui/src/form/validation'
import { encoded, fixture, host } from './import-fixture'

const controllers: ImportController[] = []
afterEach(() => { controllers.forEach(controller => controller.discard()); controllers.length = 0; vi.restoreAllMocks() })
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

it.each([
  ['format', { type: 'string', format: 'email' }, 'not-email'],
  ['const', { type: 'string', const: 'only' }, 'other'],
  ['multipleOf', { type: 'integer', multipleOf: 2 }, '3'],
  ['exclusiveMinimum', { type: 'integer', exclusiveMinimum: 2 }, '2'],
  ['reference', { $ref: '#/$defs/even' }, '3'],
])('C7 F03 shared operation validator rejects %s and maps only safe field codes', (_name, constraint, value) => {
  const { model, caps } = fixture(), numeric = ['multipleOf', 'exclusiveMinimum', 'reference'].includes(_name)
  const field = numeric ? 'amount' : 'code'
  const schema = model.entities.worker.writeSchema!
  schema.properties[field] = constraint
  schema.$defs = { even: { type: 'integer', multipleOf: 2 } }
  const definition = importDefinition(model, caps, 'worker')!, file = parseCsv(encoded(`name,${field}\nNew,${value}`))
  const row = normalizeImport(file, autoMapping(file, definition), definition, 'create')[0]
  expect(formValidator(schema).safeParse(row.values).success).toBe(false)
  expect(row.state).toBe('invalid')
  expect(row.issues).toContainEqual({ code: 'schema', field })
  expect(JSON.stringify(row.issues)).not.toContain(value)
})
it('C7 F03 validates whole-row allOf/if/then and partial update projection without defaults in payload', () => {
  const { model, caps } = fixture()
  const schema = model.entities.worker.writeSchema!
  schema.allOf = [{ if: { properties: { status: { const: 'active' } }, required: ['status'] }, then: { properties: { amount: { multipleOf: 2 } }, required: ['amount'] } }]
  schema.properties.code.default = 'local-default'
  model.entities.worker.updateSchema = { ...schema, required: ['name'] }
  const definition = importDefinition(model, caps, 'worker')!
  const normalize = (text: string, mode: 'create' | 'update') => { const file = parseCsv(encoded(text)); return normalizeImport(file, autoMapping(file, definition), definition, mode)[0] }
  expect(normalize('name,status,amount\nNew,active,3', 'create').issues).toContainEqual({ code: 'schema', field: 'amount' })
  expect(normalize('id,code\none,changed', 'update')).toMatchObject({ state: 'pending', values: { code: 'changed' }, issues: [] })
  expect(normalize('name\nNew', 'create').values).toEqual({ name: 'New' })
})
it('C7b point 7 sends only the changed field and top-level version in the real PATCH body', async () => {
  const { model, caps } = fixture()
  model.entities.worker.updateSchema!.properties.code.default = 'local-default'
  const definition = importDefinition(model, caps, 'worker')!
  expect(definition.schemas.update.properties.code.default).toBe('local-default')
  const file = parseCsv(encoded('id,version,name\none,7,After'))
  const rows = normalizeImport(file, autoMapping(file, definition), definition, 'update')
  const transport = host({ request: async () => ({ data: [{ id: 'one', version: 7, name: 'Before', code: 'stored-code' }], next_cursor: null }) })
  const write = vi.spyOn(transport.host, 'write')
  const controller = new ImportController(definition, rows, transport.host)
  controllers.push(controller)
  await controller.prepare()
  await controller.confirm(false)
  expect(write).toHaveBeenCalledOnce()
  const [path, method, body] = write.mock.calls[0]
  expect(path).toBe('/api/worker/one')
  expect(method).toBe('PATCH')
  expect(body).toEqual({ name: 'After', version: 7 })
  expect(controller.rows[0].state).toBe('succeeded')
})
it('C7b point 12 form and import agree on the same conditional schema and inputs', () => {
  const { model, caps } = fixture()
  const schema = model.entities.worker.writeSchema!
  schema.allOf = [{ if: { properties: { status: { const: 'active' } }, required: ['status'] }, then: { properties: { amount: { multipleOf: 2 } }, required: ['amount'] } }]
  const definition = importDefinition(model, caps, 'worker')!
  definition.schemas.create = schema
  expect(definition.schemas.create).toBe(schema)
  const outcomes = ['active', 'inactive'].map(status => {
    const input = { name: 'New', status, amount: 3 }
    const form = formValidator(schema).safeParse(input)
    const file = parseCsv(encoded(`name,status,amount\nNew,${status},3`))
    const row = normalizeImport(file, autoMapping(file, definition), definition, 'create')[0]
    expect(row.values).toEqual(input)
    return { input, form: { accepted: form.success, paths: form.success ? [] : form.error.issues.map(issue => issue.path.join('.')) }, import: { accepted: row.state === 'pending', paths: row.issues.map(issue => issue.field) } }
  })
  console.info('C7B_FORM_VS_IMPORT=' + JSON.stringify(outcomes))
  expect(outcomes).toEqual([
    { input: { name: 'New', status: 'active', amount: 3 }, form: { accepted: false, paths: ['amount'] }, import: { accepted: false, paths: ['amount'] } },
    { input: { name: 'New', status: 'inactive', amount: 3 }, form: { accepted: true, paths: [] }, import: { accepted: true, paths: [] } },
  ])
})
it('C7 F03 UTC datetime requires Z even when an offset represents the same instant', () => {
  const { rows } = fixture()
  expect(rows('name,due\nNew,2026-12-15T12:00:00+00:00')[0].issues).toContainEqual({ code: 'date', field: 'due' })
  expect(rows('name,due\nNew,2026-12-15T12:00:00Z')[0].state).toBe('pending')
})
it('C7 F05 rejects high-density 2 MiB input at the first excessive record before malformed suffix', () => {
  const text = 'name\n' + 'x\n'.repeat((IMPORT_LIMITS.bytes - 8) / 2) + '"'
  expect(encoded(text).length).toBeGreaterThan(IMPORT_LIMITS.bytes - 10)
  expect(encoded(text).length).toBeLessThanOrEqual(IMPORT_LIMITS.bytes)
  expect(() => parseCsv(encoded(text), ',')).toThrow('row_limit')
  try { parseCsv(encoded(text), ',') } catch (error) { expect(error).toMatchObject({ line: 1002 }) }
})
it('C7 F05 trailing blanks are counted without allocating a record per blank', () => {
  const text = 'name\nx\n' + '\n'.repeat(IMPORT_LIMITS.bytes - 8)
  const original = Array.prototype.push
  let records = 0
  Array.prototype.push = function(this: any[], ...items: any[]) {
    records += items.filter(item => item && typeof item === 'object' && Array.isArray(item.cells)).length
    return original.apply(this, items)
  }
  let parsed
  try { parsed = parseCsv(encoded(text), ',') } finally { Array.prototype.push = original }
  expect(parsed!.records).toEqual([{ recordNumber: 1, lineStart: 2, cells: ['x'] }])
  expect(records).toBeLessThanOrEqual(1001)
  expect(() => parseCsv(encoded('name\n' + 'x\n'.repeat(999) + '\n\nx'), ',')).toThrow('row_limit')
})
it.each([' ', '\t', '\u00a0', '\n'])('C7 L07 ID/ref boundary whitespace %j is a row error before any request', async whitespace => {
  for (const field of ['id', 'team_id']) for (const value of [whitespace + 'one', 'one' + whitespace]) {
    const f = fixture(), quote = '"' + value + '"', file = parseCsv(encoded(`name,${field}\n  text stays  ,${quote}`), ',')
    const rows = normalizeImport(file, autoMapping(file, f.definition), f.definition, field === 'id' ? 'update' : 'create')
    const request = vi.fn(async () => ({ data: [], next_cursor: null })), write = vi.fn(async () => ({}))
    const controller = new ImportController(f.definition, rows, host({ request, write }).host); controllers.push(controller)
    await controller.prepare()
    expect(controller.rows[0].issues).toContainEqual({ code: 'identifier_whitespace', field })
    expect(controller.rows[0].values.name).toBe('  text stays  ')
    expect(request).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled()
  }
})
it('C7 F07 explicit observed-match acknowledgment is separate from success and sends no request', async () => {
  const f = fixture(), write = vi.fn(async () => { throw new TypeError('lost') })
  let version = 1
  const request = vi.fn(async () => ({ data: [{ id: 'one', version, name: version === 1 ? 'Before' : 'After' }], next_cursor: null }))
  const controller = new ImportController(f.definition, f.rows('id,name\none,After', 'update'), host({ write, request }).host); controllers.push(controller)
  await controller.prepare(); await controller.confirm(false); version = 2; await controller.resume()
  expect(controller.rows[0]).toMatchObject({ state: 'unknown', resolution: 'observed_match' })
  const reads = request.mock.calls.length
  ;(controller as any).acknowledgeObserved(1)
  expect(controller.rows[0].state).toBe('reviewed_observed'); expect(controller.counts.succeeded).toBe(0)
  expect((controller.counts as any).reviewed_observed).toBe(1); expect(controller.phase).toBe('completed')
  expect(controller.csv(() => '')).toContain('"reviewed_observed"')
  expect(write).toHaveBeenCalledOnce(); expect(request).toHaveBeenCalledTimes(reads)
})
it('C7 D02 memory hashes and timestamped attempt history retain original key and response version across retry', async () => {
  const f = fixture(), bytes = encoded('name\nNew'), file = await (csv as any).parseImportFile(bytes)
  expect((file as any).fileByteHash).toBe(sha(bytes))
  const controller = new (ImportController as any)(f.definition, normalizeImport(file, ['name'], f.definition, 'create'), host({ write: vi.fn().mockRejectedValueOnce({ status: 429, retryAfter: '0' }).mockResolvedValueOnce({ id: 'saved', version: 7 }) }).host, file.fileByteHash)
  controllers.push(controller)
  expect((controller as any).fileByteHash).toBe(sha(bytes))
  await controller.prepare(); await controller.confirm(false)
  const row = controller.rows[0] as any, key = row.createKey, planHash = (controller as any).planHash, payloadHash = row.payloadHash
  expect(payloadHash).toBe(sha(JSON.stringify({ name: 'New' })))
  expect(planHash).toMatch(/^[a-f0-9]{64}$/)
  expect(row.attemptHistory).toEqual([expect.objectContaining({ ordinal: 1, startedAt: expect.any(Number), finishedAt: expect.any(Number), outcome: 'rate_limited', httpStatus: 429, errorCode: 'rate_limit' })])
  await controller.resume()
  expect(row.createKey).toBe(key); expect(row.payloadHash).toBe(payloadHash); expect((controller as any).planHash).toBe(planHash)
  expect(row.attemptHistory).toHaveLength(2)
  expect(row.attemptHistory[1]).toMatchObject({ ordinal: 2, outcome: 'succeeded', confirmedVersion: 7, confirmedId: 'saved' })
  for (const attempt of row.attemptHistory) { expect(attempt.startedAt).toBeLessThanOrEqual(attempt.finishedAt); expect(attempt.correlationId).toBeTruthy() }
  expect(controller.csv(() => '').split('\r\n')[0]).toBe('\uFEFF"record_number";"line_start";"operation";"id";"status";"error_code";"error";"correlation";"create_retry_key"')
  const second = new ImportController(f.definition, f.rows('name\nNew'), host().host); controllers.push(second)
  await second.prepare(); await second.confirm(false)
  expect(second.rows[0].createKey).not.toBe(key)
})
