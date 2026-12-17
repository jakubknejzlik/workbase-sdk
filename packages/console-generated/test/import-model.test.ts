import { expect, it } from 'vitest'
import { IMPORT_LIMITS, ImportError, parseCsv, resultCsv } from '../src/import-csv'
import { autoMapping, importDefinition, normalizeImport, importValue, validateMapping } from '../src/import-model'
import { fixture, encoded } from './import-fixture'

it('U01 BOM, quoted delimiters/newlines, escaped quotes, CRLF and physical line positions', () => {
  for (const bom of ['', '\uFEFF']) {
    const file = parseCsv(encoded(bom + 'name;code\r\n"A; B\r\nC";"a""b"\r\nD;e\r\n'))
    expect(file.records).toEqual([{ recordNumber: 1, lineStart: 2, cells: ['A; B\r\nC', 'a"b'] }, { recordNumber: 2, lineStart: 4, cells: ['D', 'e'] }])
  }
})
it.each([new Uint8Array([0xff, 0xfe, 65, 0]), new Uint8Array([0xc3, 0x28]), encoded('name\nA\0'), encoded('name\n\uFEFFA')])('U02 rejects invalid encoding globally: %j', bytes => {
  expect(() => parseCsv(bytes)).toThrow('encoding')
})
it('U02 encoding failures report the physical source line and byte offset; valid multibyte scalars survive', () => {
  const prefix = encoded('name\r\nA')
  for (const suffix of [[0xc3, 0x28], [0], [0xef, 0xbb, 0xbf], [0xed, 0xa0, 0x80]]) {
    try { parseCsv(new Uint8Array([...prefix, ...suffix])); throw new Error('accepted invalid encoding') }
    catch (error) { expect(error).toMatchObject({ code: 'encoding', line: 2, byteOffset: prefix.length }) }
  }
  expect(parseCsv(encoded('name\n漢😀')).records[0].cells).toEqual(['漢😀'])
})
it.each(['name,code\n"open,x', 'name,code\n"closed"bad,x', 'name,code\nx', 'name,name\nx,y', 'name,\nx,y', '__proto__\nx', 'constructor\nx', 'prototype\nx'])('U02 malformed structure/header is globally rejected: %s', text => {
  expect(() => parseCsv(encoded(text), ',')).toThrow(ImportError)
})
it('U02 automatic delimiter requires consistency and rejects ambiguity', () => {
  expect(() => parseCsv(encoded('a,b;c\n1,2;3'))).toThrow('delimiter')
  expect(() => parseCsv(encoded('name,code\nx'))).toThrow('ragged')
})
it.each([1, 100, 101, 205, 1000])('U03 parses all %i logical records without truncation', count => {
  const file = parseCsv(encoded('name\n' + Array.from({ length: count }, (_, i) => `row-${i}`).join('\n')))
  expect(file.records).toHaveLength(count); expect(file.records.at(-1)?.recordNumber).toBe(count)
})
it('U03 rejects 0/1001 records; 2 MiB and 100 column boundaries are exact', () => {
  for (const text of ['name', 'name\n' + Array(1001).fill('row').join('\n')]) expect(() => parseCsv(encoded(text))).toThrow('row_limit')
  const exact = 'name\n' + 'x'.repeat(IMPORT_LIMITS.bytes - 5)
  expect(parseCsv(encoded(exact)).records[0].cells[0].length).toBe(IMPORT_LIMITS.bytes - 5)
  expect(() => parseCsv(encoded(exact + 'x'))).toThrow('file_limit')
  const csv = (count: number) => encoded(Array.from({ length: count }, (_, i) => `f${i}`).join(',') + '\n' + Array(count).fill('x').join(','))
  expect(parseCsv(csv(100), ',').headers).toHaveLength(100)
  expect(() => parseCsv(csv(101), ',')).toThrow('column_limit')
})
it('U03 normalized JSON row byte boundary 64000/64001, not UTF-16 length', () => {
  const { definition } = fixture(); definition.fields.find(field => field.name === 'name')!.create = { type: 'string', maxLength: 100000 }
  const normalize = (size: number) => { const file = parseCsv(encoded('name\n' + 'é'.repeat(31994) + 'x'.repeat(size))); return normalizeImport(file, ['name'], definition, 'create') }
  expect(new TextEncoder().encode(JSON.stringify(normalize(1)[0].values))).toHaveLength(64000)
  expect(() => normalize(2)).toThrow('row_bytes')
})
it('U04 automaps only exact IDs or unique labels and requires explicit unknown ignore', () => {
  const { definition } = fixture(); definition.fields[0].label = 'Caption'; definition.fields[1].label = 'Caption'
  const file = parseCsv(encoded('name,Caption,unknown\nx,y,z'), ',')
  expect(autoMapping(file, definition)).toEqual(['name', null, null])
  expect(() => validateMapping(file, ['name', 'code', null], definition)).toThrow('mapping')
  expect(() => validateMapping(file, ['name', 'name', ''], definition)).toThrow('duplicate_mapping')
  expect(() => validateMapping(file, ['name', 'code', ''], definition)).not.toThrow()
  const metadata = parseCsv(encoded('id,name\nspoof,New'))
  expect(() => validateMapping(metadata, ['', 'name'], definition)).toThrow('forbidden_field')
})
it('U05 operation schemas, protected fields, masks and ineligible entities fail closed', () => {
  const { model, caps, definition } = fixture()
  for (const name of ['organization_id', 'created_at', 'user', 'hidden', 'calculated', 'secret']) {
    const file = parseCsv(encoded(`${name}\nx`))
    expect(() => validateMapping(file, [''], definition)).toThrow('forbidden_field')
  }
  const readOnly = structuredClone(caps); readOnly.entities.worker.operations = ['read']
  expect(importDefinition(model, readOnly, 'worker')).toBeUndefined()
  model.entities.worker.commandsOnly = true; expect(importDefinition(model, caps, 'worker')).toBeUndefined()
  model.entities.worker.commandsOnly = false; caps.entities.worker.readable = ['id', 'name']; caps.entities.worker.operations = ['read', 'update']
  expect(importDefinition(model, caps, 'worker')).toBeUndefined()
  for (const name of ['users', 'memberships', 'identity_profiles', 'workflow_runs']) { model.entities[name] = model.entities.worker; caps.entities[name] = { ...caps.entities.worker, operations: ['read', 'create'] }; expect(importDefinition(model, caps, name)).toBeUndefined() }
})
it('U06 scalar conversion preserves text, omit/null/default and formula strings without evaluating', () => {
  const { definition, rows } = fixture()
  expect(rows('name,code,amount,approved,status\n  =A1  ,\\N,42,false,active')[0].values).toEqual({ name: '  =A1  ', code: null, amount: 42, approved: false, status: 'active' })
  expect(rows('name,code\nx,\\\\N')[0].values.code).toBe('\\N')
  expect(rows('name,code\nx,')[0].values).toEqual({ name: 'x' })
  expect(rows('name,code\n,x')[0].issues).toContainEqual({ code: 'required', field: 'name' })
  const name = definition.fields.find(field => field.name === 'name')!; name.create!.default = 'Default'
  expect(normalizeImport(parseCsv(encoded('name,code\n,x')), ['name', 'code'], definition, 'create')[0].issues).toEqual([])
})
it.each([['amount', '9007199254740992'], ['amount', '1,2'], ['amount', 'NaN'], ['amount', '1e3'], ['amount', '-1'], ['approved', 'yes'], ['status', 'Active'], ['day', '2026-02-29'], ['due', '2026-02-30T12:00:00Z'], ['due', '2026-12-15 12:00:00'], ['name', '\\N']])('U06 rejects invalid %s value %s', (field, value) => {
  const { definition } = fixture()
  expect(() => importValue(value, definition.fields.find(item => item.name === field)!, 'create')).toThrow(ImportError)
})
it('U07 modes, duplicate IDs and identical creates; no guessed upsert', () => {
  const { rows, definition } = fixture()
  expect(rows('id,name\nexisting,X', 'create')[0].issues).toContainEqual({ code: 'id' })
  expect(rows('id,name\n,X', 'update')[0].issues).toContainEqual({ code: 'id' })
  expect(rows('id,name\nexisting,X\n,Y', 'mixed').map(row => row.operation)).toEqual(['update', 'create'])
  expect(rows('id,name\nx,X\nx,Y', 'update').every(row => row.issues.some(issue => issue.code === 'duplicate_id'))).toBe(true)
  expect(rows('name\nX\nX').every(row => row.issues.some(issue => issue.code === 'duplicate_create'))).toBe(true)
  definition.fields.find(field => field.name === 'code')!.update = undefined
  const file = parseCsv(encoded('id,name,code\nx,X,Y'))
  expect(normalizeImport(file, ['id', 'name', 'code'], definition, 'mixed')[0].issues).toContainEqual({ code: 'field_operation', field: 'code' })
})
it('U15 result CSV quotes and neutralizes all formula/whitespace prefixes without including source values', () => {
  const values = ['=1', '+1', '-1', '@x', ' \t\n=1', '\ttext', '<img src=x onerror=alert(1)>', '"quoted";\r\n']
  const csv = resultCsv(['status'], values.map(value => [value]))
  expect(csv.startsWith('\uFEFF"status"\r\n')).toBe(true)
  const parsed = parseCsv(encoded(csv), ';')
  expect(parsed.records.slice(0, 6).every(row => row.cells[0].startsWith("'"))).toBe(true)
  expect(parsed.records[6].cells[0]).toBe(values[6]); expect(parsed.records[7].cells[0]).toBe(values[7])
})
