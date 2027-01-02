import { env } from 'cloudflare:workers'
import { reset } from 'cloudflare:test'
import { beforeEach, expect, it } from 'vitest'
import { defineInstance } from '../src/config'
import { refEqualityToken } from '../src/entity-constraints'
import { checkEntityConstraints } from '../src/kernel/schema-check'
import { splitStatements } from '../src/kernel/migrations'
import { coreMigrations } from '../src/migrations/model-b'
import { plan } from '../src/migrations/planner'
import { initialSchema } from '../src/migrations/schema'

beforeEach(reset)

const apply = (statements: readonly string[]) => env.DB.batch(statements.map(statement => env.DB.prepare(statement)))
const run = (sql: string) => apply(splitStatements(sql))
const schema = async () => (await env.DB.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT GLOB '_cf_*' ORDER BY type,name").all()).results
const rows = async (table: string) => (await env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results

it('rolls back a refused rebuild with the difference as its reason', async () => {
  const from = defineInstance({ id: 'guarded', revision: 1, roles: ['owner'], entities: { people: { fields: { name: { type: 'string' } } } } })
  const to = defineInstance({ ...from, revision: 2, entities: { people: { ...from.entities.people, fields: { ...from.entities.people.fields, lead: { type: 'ref', entity: 'people' } } } } })
  await run(initialSchema(from))
  await run('CREATE INDEX untracked_idx ON people(name);')
  const before = { schema: await schema(), revisions: await rows('instance_meta') }
  await expect(run(plan(from, to).sql)).rejects.toThrow('NOT NULL constraint failed: workbase_rebuild_people_2_guard.rebuild_requires_review_people_indexes: SQLITE_CONSTRAINT')
  expect({ schema: await schema(), revisions: await rows('instance_meta') }).toEqual(before)
})

it('rolls back a refused model B rebuild with its reason', async () => {
  await run(`CREATE TABLE memberships (user_id TEXT PRIMARY KEY, organization_id TEXT, role TEXT CHECK (role IN ('owner')));
    INSERT INTO memberships VALUES ('u','org','owner');`)
  const statements = await coreMigrations()[0].statements!(env.DB)
  // The catalog changes between planning and the atomic batch, so the SQL witness refuses.
  await run('CREATE TABLE child (member TEXT REFERENCES memberships(user_id) ON DELETE CASCADE);')
  const before = { schema: await schema(), memberships: await rows('memberships') }
  await expect(apply(statements.flatMap(splitStatements))).rejects.toThrow('NOT NULL constraint failed: workbase_model_b_guard.rebuild_requires_review: SQLITE_CONSTRAINT')
  expect({ schema: await schema(), memberships: await rows('memberships') }).toEqual(before)
})

const equality = { kind: 'ref_equality' as const, name: 'location_client', field: 'client', through: 'location', targetField: 'client' }
const bookings = (revision: number, constraints: (typeof equality)[]) => defineInstance({ id: 'equality', revision, roles: ['owner'], entities: {
  client: { fields: { name: { type: 'string' } } },
  location: { displayField: 'id', fields: { client: { type: 'ref', entity: 'client' } } },
  booking: { displayField: 'id', fields: { client: { type: 'ref', entity: 'client' }, location: { type: 'ref', entity: 'location' } }, constraints },
} })

it('rolls back a constraint on mismatched rows with the constraint token as its reason', async () => {
  const from = bookings(1, [])
  await run(initialSchema(from))
  await run(`INSERT INTO organizations VALUES ('org','Org');
    INSERT INTO client (id,organization_id,name,created_at,updated_at) VALUES ('a','org','A','t','t'),('b','org','B','t','t');
    INSERT INTO location (id,organization_id,client,created_at,updated_at) VALUES ('l','org','a','t','t');
    INSERT INTO booking (id,organization_id,client,location,created_at,updated_at) VALUES ('x','org','b','l','t','t');`)
  const before = { schema: await schema(), bookings: await rows('booking'), revisions: await rows('instance_meta') }
  const token = refEqualityToken('booking', equality.name)
  await expect(run(plan(from, bookings(2, [equality])).sql)).rejects.toThrow(`NOT NULL constraint failed: ${token}_guard.${token}: SQLITE_CONSTRAINT`)
  expect({ schema: await schema(), bookings: await rows('booking'), revisions: await rows('instance_meta') }).toEqual(before)
})

it('accepts the released quoting of the snapshot table and still reports a changed one', async () => {
  const config = defineInstance({ id: 'immutable', revision: 1, roles: ['owner'], entities: {
    client: { fields: { name: { type: 'string' } } },
    location: { displayField: 'id', fields: { client: { type: 'ref', entity: 'client' } }, constraints: [{ kind: 'ref_immutable', name: 'client_fixed', field: 'client', referencedBy: { entity: 'booking', field: 'location' } }] },
    booking: { displayField: 'id', fields: { location: { type: 'ref', entity: 'location' } } },
  } })
  await run(initialSchema(config))
  const snapshot = (await env.DB.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB '*_snapshot'").first<string>('name'))!
  await checkEntityConstraints(env.DB, config)
  await run(`DROP TABLE "${snapshot}"; CREATE TABLE "${snapshot}" ("id" TEXT PRIMARY KEY, "organization_id" TEXT NOT NULL, "value" TEXT);`)
  await checkEntityConstraints(env.DB, config)
  await run(`DROP TABLE "${snapshot}"; CREATE TABLE "${snapshot}" ("id" TEXT PRIMARY KEY, "organization_id" TEXT, "value" TEXT);`)
  await expect(checkEntityConstraints(env.DB, config)).rejects.toThrow('Schema drift')
})
