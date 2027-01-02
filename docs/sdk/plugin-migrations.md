# Plugin migrations

A plugin lists its migrations in `migrations`. Each one has a `name` and fixed
`sql` text. The ledger stores the SHA-256 of that text and refuses to start when
it changes, so a released migration is never edited: a change is a new migration.

## Write a migration with builders

Builders run once, on your machine. You release the SQL they produced, not the
builders, so a later `ts-query` upgrade cannot change the checksum.

1. Write a script outside `src`, for example `scripts/write-001.ts`:

   ```ts
   import { Q, T, writeMigration } from '@workbasehq/core/migrations/write'

   await writeMigration('src/migrations/001_things.ts', '001_things', [
     Q.createTable('things')
       .column('id', T.string(), { primaryKey: true })
       .column('organization_id', T.string(), { nullable: false })
       .column('name', T.string(), { nullable: false }),
     Q.createIndex('things_org_idx').on('things').column('organization_id').column('id'),
   ])
   ```

2. Run it with Bun or tsx: `bun scripts/write-001.ts`.
3. Commit the created file and add it to the plugin:

   ```ts
   import things from './migrations/001_things'

   export const plugin = { name: 'things', version: '1.0.0', migrations: [things] }
   ```

4. Lock the checksum in a test, so that an accidental change fails before a
   deploy does:

   ```ts
   import { createHash } from 'node:crypto'
   import { expect, it } from 'vitest'
   import things from '../src/migrations/001_things'

   it('keeps the released migration', () => {
     expect(createHash('sha256').update(things.sql).digest('hex')).toBe('<digest of the released SQL>')
   })
   ```

`writeMigration` never replaces a file. Before the first release you may delete
the file and run the script again. After a release, write a new migration. Do not
edit the created file by hand.

## SQL that ts-query cannot write

Pass it as a string in the same list, for example a trigger, a `PRAGMA`, a virtual
table or an expression index:

```ts
'CREATE TRIGGER things_keep BEFORE DELETE ON things BEGIN SELECT RAISE(ABORT, \'things_keep\'); END'
```

Builders take the same list, and `Cond` and `L` are exported for partial indexes
and defaults. Do not add `BEGIN`, `COMMIT` or other transaction control: one
migration and its ledger entry already run in one D1 batch.

## The repository check

In this repository `bun run check:ci-invariants` refuses new handwritten `CREATE`,
`ALTER` and `DROP` statements in package sources. Files created by
`writeMigration` pass while they are unchanged. Statements that were released
before the check are listed in `scripts/handwritten-ddl-released.ts`.
