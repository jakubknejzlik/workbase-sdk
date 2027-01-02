import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { writeMigration } from '../packages/core/src/migrations/write'
import { handwrittenDdlFailures, handwrittenStatements } from './check-handwritten-ddl'
import { registerTempDir, cleanupTempDir } from './lib/test-temp-dir.mjs'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) cleanupTempDir(root) })
function tree(files: Record<string, string>) {
  const root = registerTempDir(mkdtempSync(join(tmpdir(), 'handwritten-ddl-'))); roots.push(root)
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), source)
  }
  return root
}

it('passes on the current code', () => {
  expect(handwrittenDdlFailures(process.cwd())).toEqual([])
})

it.each([
  ['CREATE TABLE things (id TEXT)', 'CREATE TABLE things'],
  ['create unique index things_name ON things(name)', 'CREATE UNIQUE INDEX things_name'],
  ['CREATE TEMP TABLE IF NOT EXISTS "things" (id TEXT)', 'CREATE TEMP TABLE things'],
  ['CREATE VIEW things AS SELECT 1', 'CREATE VIEW things'],
  ['ALTER TABLE things ADD COLUMN name TEXT', 'ALTER TABLE things'],
  ['ALTER TABLE things RENAME COLUMN name TO title', 'ALTER TABLE things'],
  ['DROP TABLE IF EXISTS things', 'DROP TABLE things'],
  ['DROP INDEX things_name', 'DROP INDEX things_name'],
])('refuses %s', (sql, found) => {
  expect(handwrittenDdlFailures(tree({ 'packages/a/src/migration.ts': `export const sql = ${JSON.stringify(sql)}` }), {}))
    .toEqual([`packages/a/src/migration.ts: handwritten ${found}; generate it with ts-query`])
})

it('reads template literals and .sql files in nested packages', () => {
  const root = tree({ 'packages/a/b/src/x.ts': 'export const f = (table: string) => `DROP TABLE ${table}`', 'packages/a/src/y.sql': 'DROP TABLE things;' })
  expect(handwrittenDdlFailures(root, {})).toEqual(['packages/a/b/src/x.ts: handwritten DROP TABLE ${}; generate it with ts-query', 'packages/a/src/y.sql: handwritten DROP TABLE things; generate it with ts-query'])
})

it.each([
  'PRAGMA defer_foreign_keys = ON',
  'CREATE TRIGGER t AFTER INSERT ON things BEGIN SELECT 1; END',
  'DROP TRIGGER t',
  'CREATE VIRTUAL TABLE search USING fts5(body)',
  'ALTER TABLE things RENAME TO others',
  'CREATE INDEX things_name ON things(organization_id, lower(name))',
  "INSERT INTO log VALUES ('DROP TABLE things') -- DROP TABLE things",
])('allows what ts-query cannot write and plain data: %s', sql => {
  expect(handwrittenStatements(sql)).toEqual([])
})

it('ignores code comments and test files', () => {
  expect(handwrittenDdlFailures(tree({ 'packages/a/src/x.ts': '// DROP TABLE things\nexport {}', 'packages/a/src/x.test.ts': "'DROP TABLE things'", 'packages/a/test/y.ts': "'DROP TABLE things'" }), {})).toEqual([])
})

it('refuses an addition to, or a change of, a released file', () => {
  const released = { 'packages/a/src/released.ts': { 'DROP TABLE things': 1 } }
  const check = (source: string) => handwrittenDdlFailures(tree({ 'packages/a/src/released.ts': source }), released)
  expect(check("export const sql = 'DROP TABLE things'")).toEqual([])
  expect(check("export const sql = 'DROP TABLE things; DROP TABLE things'")).toHaveLength(1)
  expect(check("export const sql = 'DROP TABLE things; DROP TABLE others'")).toHaveLength(1)
  expect(check('export {}')).toHaveLength(1)
})

it('accepts a file written from builders until it is edited by hand', async () => {
  const root = tree({ 'packages/a/src/keep.ts': 'export {}' })
  const file = join(root, 'packages/a/src/001_things.ts')
  await writeMigration(file, '001_things', ['DROP TABLE things'])
  expect(handwrittenDdlFailures(root, {})).toEqual([])
  writeFileSync(file, `${(await import('node:fs')).readFileSync(file, 'utf8')}export const more = 'DROP TABLE others'\n`)
  expect(handwrittenDdlFailures(root, {})).toHaveLength(2)
})
