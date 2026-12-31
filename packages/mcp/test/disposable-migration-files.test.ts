import { expect, it } from 'vitest'
import { migrationFiles } from '../src/disposable.ts'

it('joins adjacent generated batches in order and keeps every domain migration in its own file', () => {
  expect(migrationFiles([
    { name: 'ledger', sql: 'CREATE TABLE a(x);' }, { name: 'ledger', sql: 'CREATE TABLE b(x)' },
    { name: '0001_r1_sql', sql: 'CREATE TABLE c(x);' }, { name: '0002_r2_sql', sql: 'CREATE TABLE d(x);' },
    { name: 'ledger', sql: 'DROP TABLE a;' },
  ])).toEqual([
    { name: '0001_ledger.sql', sql: 'CREATE TABLE a(x);\n;\nCREATE TABLE b(x)\n;\n' },
    { name: '0002_0001_r1_sql.sql', sql: 'CREATE TABLE c(x);\n;\n' },
    { name: '0003_0002_r2_sql.sql', sql: 'CREATE TABLE d(x);\n;\n' },
    { name: '0004_ledger.sql', sql: 'DROP TABLE a;\n;\n' },
  ])
})
it('leaves domain migrations that follow each other separate', () => {
  expect(migrationFiles([{ name: '0001_r1_sql', sql: 'A' }, { name: '0001_r1_sql', sql: 'B' }])).toHaveLength(2)
})
it('keeps a batch that defers foreign keys in its own transaction', () => {
  const ledger = (...batches: string[]) => migrationFiles(batches.map(sql => ({ name: 'ledger', sql }))).map(file => file.sql.split('\n;\n').filter(Boolean))
  expect(ledger('A', 'B', 'PRAGMA defer_foreign_keys = ON; C', 'D', 'E')).toEqual([['A', 'B'], ['PRAGMA defer_foreign_keys = ON; C'], ['D', 'E']])
  expect(ledger('A', 'B', 'x REFERENCES y DEFERRABLE INITIALLY DEFERRED', 'C', 'D')).toEqual([['A', 'B'], ['x REFERENCES y DEFERRABLE INITIALLY DEFERRED'], ['C'], ['D']])
})
