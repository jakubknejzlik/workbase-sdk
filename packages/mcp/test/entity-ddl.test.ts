import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { defineInstance, type InstanceConfig } from '@workbasehq/core/config'
import { uniqueIndexName } from '../../core/src/entity-constraints'
import { initialSchema } from '@workbasehq/core/migrations/schema'
import { plan } from '@workbasehq/core/migrations/planner'
import { checkSchema, lockBytes, parseLock, schemaLock } from '@workbasehq/core/migrations/schema-lock'
import { checkEntityConstraints, checkInstanceSchema } from '@workbasehq/core/kernel/schema-check'
import { snapshot } from '../src/offline'
import { physical } from '../src/sdk-upgrade-worker'
import { accounts, entities, inline, tricky, unconstrained } from './fixtures/entity-ddl/config'
import released from './fixtures/entity-ddl/released-0.7.0.json'

const open = (sql: string) => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(sql)
  return db
}
/** Applies one migration as a single transaction, like D1. */
const apply = (db: DatabaseSync, sql: string) => {
  db.exec('BEGIN')
  try { db.exec(sql); db.exec('COMMIT') } catch (error) { db.exec('ROLLBACK'); throw error }
}
const d1 = (db: DatabaseSync) => ({ prepare: (sql: string) => {
  const statement = (values: (string | number)[]) => ({
    bind: (...next: (string | number)[]) => statement(next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
  })
  return statement([])
} }) as unknown as D1Database
const tables = (db: DatabaseSync) => db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all().map(row => String(row.name))
/** Columns, indexes and foreign keys as SQLite reports them. */
function shape(db: DatabaseSync, table: string) {
  const all = (pragma: string, name: string) => db.prepare(`SELECT * FROM pragma_${pragma}('${name}')`).all()
  return {
    columns: all('table_xinfo', table),
    indexes: all('index_list', table).map(({ seq: _seq, ...index }) => ({ ...index, columns: all('index_xinfo', String(index.name)) }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    foreignKeys: all('foreign_key_list', table),
  }
}
const insert = (db: DatabaseSync, table: string, row: Record<string, string | number | null>) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row).map(key => `"${key}"`).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row))
const base = (id: string) => ({ id, organization_id: 'org', created_at: 'now', updated_at: 'now' })
const item = (id: string, values: Record<string, string | number | null> = {}) => ({ ...base(id), title: id, ...values })
const seed = (db: DatabaseSync) => {
  db.exec("INSERT INTO organizations (id,name) VALUES ('org','Org')")
  insert(db, 'groups', { ...base('g1'), name: 'g' })
}

describe.each([['inline', inline], ['accounts', accounts]] as const)('new and released SQL (%s)', (key, config) => {
  const before = open(released[key])
  const after = open(initialSchema(defineInstance(config)))

  it('creates the same columns, indexes and foreign keys apart from NOT NULL on id', () => {
    expect(tables(after)).toEqual(tables(before))
    for (const table of tables(before)) {
      const expected = shape(before, table)
      if (Object.hasOwn(config.entities, table)) {
        const id = expected.columns.find(column => column.name === 'id')!
        expect(id.notnull).toBe(0)
        id.notnull = 1
      }
      expect(shape(after, table), table).toEqual(expected)
    }
  })
  it('is equal for both offline comparisons', () => {
    expect(snapshot(after)).toEqual(snapshot(before))
    expect(physical(after)).toEqual(physical(before))
  })
})

it('enforces the same checks and unique constraints as the released SQL', () => {
  const accepted = [released.inline, initialSchema(defineInstance(inline))].map(sql => {
    const db = open(sql)
    seed(db)
    const attempts: Record<string, string | number | null>[] = [
      ...tricky.map((status, i) => ({ status, title: `t${i}` })), { status: 'unknown' }, { done: 2 }, { flag: 0 },
      { quantity: 0 }, { delta: -6 }, { price: -1 }, { low: 2, high: 1 }, { low: 1, high: 1 },
      { title: 'a', status: "it's" }, { title: 'a', status: "it's" }, { title: 'b', status: '#name#' }, { title: 'b', status: '#name#' },
      { title: 'c', done: 1 }, { title: 'c', done: 1 }, { title: 'd', quantity: 1 }, { title: 'd', quantity: 1 }, { group: 'absent' },
    ]
    return attempts.map((values, i) => {
      try { insert(db, 'items', item(`i${i}`, values)); return db.prepare(`SELECT * FROM items WHERE id='i${i}'`).get() }
      catch (error) { return String((error as Error).message).split(' constraint failed')[0] }
    })
  })
  expect(accepted[1]).toEqual(accepted[0])
  expect(accepted[0].filter(result => typeof result === 'string').length).toBeGreaterThan(8)
})

const version = (revision: number, change: (items: any) => void, previous: any = unconstrained) => {
  const next = structuredClone(previous)
  next.revision = revision
  change(next.entities.items)
  return next as unknown as InstanceConfig
}
const fieldAdded = version(2, items => { items.fields.extra = { type: 'enum', required: true, values: ['a', "b'c"], default: 'a' } })
const refAdded = version(3, items => { items.fields.owner = { type: 'ref', entity: 'groups' } }, fieldAdded)
const partialAdded = version(4, items => { items.constraints.push({ kind: 'unique', name: 'extra_title', fields: ['title'], where: { field: 'extra', op: 'eq', value: "b'c" } }) }, refAdded)

async function expectNoDrift(db: DatabaseSync, config: InstanceConfig) {
  const desired = open(initialSchema(defineInstance(config)))
  await checkInstanceSchema(d1(db), defineInstance(config), {})
  expect(snapshot(db)).toEqual(snapshot(desired))
}
function upgrade() {
  const db = open(released.unconstrained)
  seed(db)
  insert(db, 'items', item('kept', { group: 'g1', status: "it's", quantity: 7 }))
  insert(db, 'items', item('child', { parent: 'kept' }))
  return db
}

it('upgrades a released schema by adding a field, a reference and a partial unique constraint', async () => {
  const db = upgrade()
  const rows = () => db.prepare('SELECT id,title,status,quantity,"group",parent FROM items ORDER BY id').all()
  const data = rows()
  let previous = defineInstance(unconstrained) as unknown as InstanceConfig
  await expectNoDrift(db, previous)
  for (const next of [fieldAdded, refAdded, partialAdded]) {
    const migration = plan(previous, next)
    expect(migration.blocked).toEqual([])
    apply(db, migration.sql)
    await expectNoDrift(db, next)
    expect(rows()).toEqual(data)
    previous = next
  }
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  insert(db, 'items', item('first', { title: 'same', extra: "b'c", owner: 'g1' }))
  expect(() => insert(db, 'items', item('second', { title: 'same', extra: "b'c" }))).toThrow('UNIQUE constraint failed')
})

it('rebuilds a released table that still has a nullable id', () => {
  const db = upgrade()
  const migration = plan(unconstrained as unknown as InstanceConfig, version(2, items => { items.fields.owner = { type: 'ref', entity: 'groups' } }))
  expect(migration.blocked).toEqual([])
  apply(db, migration.sql)
  expect(db.prepare("SELECT \"notnull\" FROM pragma_table_info('items') WHERE name='id'").get()).toEqual({ notnull: 1 })
  expect(db.prepare('SELECT count(*) AS n FROM items').get()).toEqual({ n: 2 })
})

const index = uniqueIndexName('items', 'open_title')
describe('changed or missing constraints are still drift', () => {
    const create = (edit: (sql: string) => string) => {
    const sql = edit(released.unconstrained)
    expect(sql).not.toBe(released.unconstrained)
    return sql
  }
  const edits: [string, (sql: string) => string][] = [
    ['NOT NULL removed', sql => sql.replace('"title" TEXT NOT NULL', '"title" TEXT')],
    ['NOT NULL on organization_id removed', sql => sql.replace(/(CREATE TABLE "items" \(\s+id TEXT PRIMARY KEY,\s+organization_id TEXT) NOT NULL/, '$1')],
    ['default changed', sql => sql.replace('DEFAULT 3', 'DEFAULT 4')],
    ['check changed', sql => sql.replace('"quantity" >= 1', '"quantity" >= 0')],
    ['table check missing', sql => sql.replace(',\n  CHECK ("low" <= "high")', '')],
    ['enum value changed', sql => sql.replace("'x, y) --'", "'y, x) --'")],
    ['foreign key missing', sql => sql.replace(',\n  FOREIGN KEY (organization_id, "parent") REFERENCES "items"(organization_id, id)', '')],
  ]
  it.each(edits)('%s', (_name, edit) => {
    const changed = open(create(edit))
    const desired = open(initialSchema(defineInstance(unconstrained)))
    expect(snapshot(changed)).not.toEqual(snapshot(desired))
    expect(physical(changed)).not.toEqual(physical(desired))
    seed(changed)
    const migration = plan(unconstrained as unknown as InstanceConfig, version(2, items => { items.fields.owner = { type: 'ref', entity: 'groups' } }))
    expect(() => apply(changed, migration.sql)).toThrow('rebuild_requires_review')
  })
  it.each([
    ['missing index', ''],
    ['changed predicate', `CREATE UNIQUE INDEX "${index}" ON "items"("organization_id", "title") WHERE "status" = 'open';`],
    ['literal instead of a column', `CREATE UNIQUE INDEX "${index}" ON "items"("organization_id", "title") WHERE 'status' = 'it''s';`],
    ['not unique', `CREATE INDEX "${index}" ON "items"("organization_id", "title") WHERE "status" = 'it''s';`],
  ])('reports a partial unique constraint with %s', async (_name, replacement) => {
    for (const sql of [released.inline, initialSchema(defineInstance(inline))]) {
      const db = open(sql)
      await checkEntityConstraints(d1(db), defineInstance(inline))
      db.exec(`DROP INDEX "${index}"; ${replacement}`)
      await expect(checkEntityConstraints(d1(db), defineInstance(inline))).rejects.toThrow('Schema drift')
    }
  })
})

it('keeps schema.lock.json of an unchanged project byte for byte', () => {
  const config = defineInstance(inline)
  const lock = parseLock(released.lock)
  expect(lockBytes(schemaLock(config, lock))).toBe(released.lock)
  expect(lockBytes(schemaLock(config))).toBe(released.lock)
  expect(() => checkSchema(config, lock)).not.toThrow()
  expect(Object.keys(entities)).toEqual(lock.tables.map(table => table.name).sort((a, b) => a.localeCompare(b)))
})
