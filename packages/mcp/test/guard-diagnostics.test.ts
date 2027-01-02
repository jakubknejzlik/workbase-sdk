import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { sqliteKind } from '../src/migration-replay'

const failure = (sql: string) => {
  const db = new DatabaseSync(':memory:')
  try { db.exec(sql) } catch (error) { return error } finally { db.close() }
  throw new Error('Expected a failure')
}

it('keeps the failed check diagnostic for a NOT NULL guard table only', () => {
  expect(sqliteKind(failure('CREATE TABLE workbase_model_b_guard (reason INTEGER NOT NULL); INSERT INTO workbase_model_b_guard SELECT NULLIF(0, 0);'))).toBe('check')
  expect(sqliteKind(failure('CREATE TABLE notes (title TEXT NOT NULL); INSERT INTO notes VALUES (NULL);'))).toBe('notNull')
})
