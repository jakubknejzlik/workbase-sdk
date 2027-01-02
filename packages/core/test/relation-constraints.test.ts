// `ref_equality` and `ref_immutable` enforced by the SDK, with and without the database triggers.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import sample from './fixtures/sample/config'
import { defineInstance } from '../src/config'
import { findEntityRuleViolations } from '../src/entity-rules'
import { defineAtomicOperation, executeAtomic } from '../src/execution/atomic'
import { compile } from '../src/execution/compiler'
import { coreExecutionContext, holdReleaseContext } from '../src/execution/context'
import { D1AtomicReader, D1AtomicStore } from '../src/execution/d1'
import { attachEntityRules } from '../src/execution/policies'
import type { AtomicPlan, GuardedStatement } from '../src/execution/types'
import { KernelRegistry } from '../src/kernel/registry'
import { seedStatements } from '../src/local'
import { request, setup as setupTables } from '@workbasehq/test-support/helpers'
import { dropConstraintTriggers } from './fixtures/drop-constraint-triggers'

// booking.client == booking.location.client, and location.client is locked while a booking exists.
// visit.client == visit.site.client, without a lock, so a site can change once nothing disagrees.
const ref = (entity: string) => ({ type: 'ref' as const, entity })
const entities = {
  location: { displayField: 'id', fields: { client: ref('clients'), label: { type: 'text' as const } }, constraints: [
    { kind: 'ref_immutable' as const, name: 'client_locked', field: 'client', referencedBy: { entity: 'booking', field: 'location' } },
    { kind: 'unique' as const, name: 'label_unique', fields: ['label'] },
  ] },
  booking: { displayField: 'id', fields: { client: ref('clients'), location: ref('location') }, constraints: [
    { kind: 'ref_equality' as const, name: 'location_client', field: 'client', through: 'location', targetField: 'client' },
  ] },
  site: { displayField: 'id', fields: { client: ref('clients'), label: { type: 'text' as const } } },
  visit: { displayField: 'id', fields: { client: ref('clients'), site: ref('site') }, constraints: [
    { kind: 'ref_equality' as const, name: 'site_client', field: 'client', through: 'site', targetField: 'client' },
  ] },
  note: { displayField: 'id', fields: { client: ref('clients'), label: { type: 'text' as const } } },
}
const names = Object.keys(entities)
const all = ['read' as const, 'create' as const, 'update' as const, 'delete' as const]
const config = defineInstance({ ...sample, entities: { ...sample.entities, ...entities },
  policies: { ...sample.policies, ...Object.fromEntries(names.map(name => [name, { owner: 'all', dispatcher: 'all', viewer: 'all' }])) },
  permissions: Object.fromEntries(sample.roles.map(role => [role, { ...sample.permissions[role], ...Object.fromEntries(names.map(name => [name, role === 'viewer' ? ['read' as const] : all])) }])),
})
const kernel = () => new KernelRegistry(config)

const errors = {
  locked: { status: 409, code: 'ref_immutable', detail: { constraintId: 'location.client_locked' } },
  booking: { status: 422, code: 'ref_equality_mismatch', detail: { constraintId: 'booking.location_client' } },
  visit: { status: 422, code: 'ref_equality_mismatch', detail: { constraintId: 'visit.site_client' } },
}

const snapshot = async () => Promise.all([...names, 'audit_outbox', 'idempotency_keys', 'atomic_assert']
  .map(table => env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().then(result => result.results)))

// location `used` has a booking, `free` has none; site `visited` has a visit, `empty` has none.
const rows = [
  "INSERT INTO clients (id,organization_id,name,created_at,updated_at) VALUES ('c1','org-a','One','now','now'),('c2','org-a','Two','now','now')",
  "INSERT INTO location (id,organization_id,client,label,created_at,updated_at) VALUES ('used','org-a','c1','used','now','now'),('free','org-a','c1','free','now','now')",
  "INSERT INTO booking (id,organization_id,client,location,created_at,updated_at) VALUES ('held','org-a','c1','used','now','now')",
  "INSERT INTO site (id,organization_id,client,label,created_at,updated_at) VALUES ('visited','org-a','c1','visited','now','now'),('empty','org-a','c1','empty','now','now')",
  "INSERT INTO visit (id,organization_id,client,site,created_at,updated_at) VALUES ('seen','org-a','c1','visited','now','now')",
]

// A service plan skips row policies, so it may use shapes that users cannot.
let serial = 0
function system(statements: GuardedStatement[]) {
  const operation = defineAtomicOperation({ name: 'location/system', permission: { entity: 'location', operation: 'update' }, input: z.strictObject({}),
    plan: () => ({ rules: [{ name: 'system', statements }], result: { status: 200, body: {} }, event: { entity: 'location', entityId: 'used', operation: 'location.written' } }) })
  const context = coreExecutionContext(kernel().config, { actor: { type: 'service', id: 'system' }, organizationId: 'org-a', role: 'SYSTEM', correlationId: 'synthetic' }, new D1AtomicStore(env.DB), new D1AtomicReader(env.DB), `system-${serial++}`)
  return executeAtomic(operation, {}, holdReleaseContext(context, operation))
}
async function refused(statements: GuardedStatement[], expected: object) {
  const before = await snapshot()
  await expect(system(statements)).rejects.toMatchObject(expected)
  expect(await snapshot()).toEqual(before)
}
const location = (id: string, client: string, label = id) => `('${id}','org-a','${client}','${label}','now','now')`
const locationColumns = 'INTO location (id,organization_id,client,label,created_at,updated_at) VALUES'
const siteColumns = 'INTO site (id,organization_id,client,label,created_at,updated_at) VALUES'
const visitColumns = 'INTO visit (id,organization_id,client,site,created_at,updated_at) VALUES'
const visit = (id: string, client: string, site = 'visited') => `('${id}','org-a','${client}','${site}','now','now')`
const value = async (table: string, id: string) => env.DB.prepare(`SELECT client FROM ${table} WHERE id=?`).bind(id).first('client')

describe.each([true, false])('database triggers present: %s', triggers => {
  const setup = async () => {
    const app = await setupTables(config)
    if (!triggers) await dropConstraintTriggers()
    for (const sql of rows) await env.DB.prepare(sql).run()
    return app
  }

  it('checks both sides and multi-row writes', async () => {
    await setup()
    // The referenced side, one row and several rows.
    await refused([{ sql: "UPDATE site SET client='c2' WHERE id='visited'" }], errors.visit)
    await refused([{ sql: "UPDATE site SET client='c2' WHERE organization_id='org-a'" }], errors.visit)
    await refused([{ sql: "UPDATE location SET client='c2' WHERE organization_id=?", bindings: ['org-a'] }], errors.locked)
    // The constrained side.
    await refused([{ sql: "UPDATE visit SET client='c2' WHERE id='seen'" }], errors.visit)
    await refused([{ sql: `INSERT ${visitColumns} ${visit('a', 'c1')},${visit('b', 'c2')},${visit('c', 'c1')}` }], errors.visit)
    await refused([{ sql: "UPDATE booking SET client=NULL WHERE id='held'" }], errors.booking)
    await system([{ sql: "UPDATE site SET client='c2' WHERE id='empty'" }, { sql: "UPDATE location SET client='c2' WHERE id='free'" }, { sql: "UPDATE location SET label='renamed' WHERE id='used'" }])
    expect([await value('site', 'empty'), await value('location', 'free')]).toEqual(['c2', 'c2'])
  })

  it('checks upserts', async () => {
    await setup()
    const upsert = (columns: string, row: string, action: string) => ({ sql: `INSERT ${columns} ${row} ON CONFLICT(id) DO ${action}` })
    await refused([upsert(locationColumns, location('used', 'c2'), 'UPDATE SET client=excluded.client')], errors.locked)
    await refused([upsert(siteColumns, location('visited', 'c2'), 'UPDATE SET client=excluded.client')], errors.visit)
    await refused([upsert(visitColumns, visit('seen', 'c2'), 'UPDATE SET client=excluded.client')], errors.visit)
    await system([upsert(locationColumns, location('used', 'c2', 'other'), 'UPDATE SET label=excluded.label'), upsert(locationColumns, location('used', 'c2', 'third'), 'NOTHING')])
    expect(await value('location', 'used')).toBe('c1')
  })

  it('checks INSERT OR REPLACE and UPDATE OR REPLACE', async () => {
    await setup()
    const replace = (columns: string, values: string) => ({ sql: `INSERT OR REPLACE ${columns} ${values}` })
    await refused([replace(locationColumns, location('used', 'c2'))], errors.locked)
    await refused([replace(siteColumns, location('visited', 'c2'))], errors.visit)
    await refused([replace(visitColumns, visit('seen', 'c2'))], errors.visit)
    // The unique label removes the referenced row, and the next row of the statement reuses its id.
    await refused([replace(locationColumns, `${location('replacement', 'c2', 'used')},${location('used', 'c2', 'new')}`)], errors.locked)
    await refused([{ sql: "UPDATE OR REPLACE location SET id='used',client='c2' WHERE id='free'" }], errors.locked)
    await system([replace(locationColumns, location('used', 'c1')), replace(siteColumns, location('visited', 'c1'))])
  })

  it('checks a referenced row that one plan deletes and creates again', async () => {
    await setup()
    const drop = (table: string, id: string) => ({ sql: `DELETE FROM ${table} WHERE id='${id}'` })
    const site = { sql: `INSERT ${siteColumns} ${location('visited', 'c2')}` }
    // While a row still refers to it, the foreign key refuses the delete.
    await refused([drop('site', 'visited'), site], { message: expect.stringContaining('FOREIGN KEY') })
    await refused([drop('visit', 'seen'), drop('site', 'visited'), site, { sql: `INSERT ${visitColumns} ${visit('seen', 'c1')}` }], errors.visit)
    await system([drop('visit', 'seen'), drop('site', 'visited'), site, { sql: `INSERT ${visitColumns} ${visit('seen', 'c2')}` }])
    // Nothing refers to the location at the time it changes, so the lock does not apply.
    const booking = (client: string) => ({ sql: `INSERT INTO booking (id,organization_id,client,location,created_at,updated_at) VALUES ('held','org-a','${client}','used','now','now')` })
    const recreate = { sql: `INSERT ${locationColumns} ${location('used', 'c2')}` }
    await refused([drop('booking', 'held'), drop('location', 'used'), recreate, booking('c1')], errors.booking)
    await system([drop('booking', 'held'), drop('location', 'used'), recreate, booking('c2')])
    expect([await value('site', 'visited'), await value('location', 'used')]).toEqual(['c2', 'c2'])
  })

  it('reports the lock when one write breaks both constraints', async () => {
    await setup()
    await refused([{ sql: "UPDATE location SET client='c2' WHERE id='used'" }], errors.locked)
    await refused([{ sql: `INSERT OR REPLACE ${locationColumns} ${location('used', 'c2')}` }], errors.locked)
  })

  it('keeps the changes() chain of a plan around the capture of old values', async () => {
    await setup()
    const replace = (client: string): GuardedStatement => ({ sql: `INSERT OR REPLACE INTO location (id,organization_id,client,label,created_at,updated_at) SELECT 'used','org-a','${client}','used','now','now' WHERE changes()=1` })
    const gate = (id: string): GuardedStatement => ({ sql: `UPDATE note SET label='gate' WHERE id='${id}'` })
    await env.DB.prepare("INSERT INTO note (id,organization_id,label,created_at,updated_at) VALUES ('n','org-a','x','now','now')").run()
    // The gate matches nothing, so the replacement writes nothing.
    await system([gate('absent'), replace('c2'), { sql: "UPDATE note SET label='wrong' WHERE changes()=1" }])
    expect(await value('location', 'used')).toBe('c1')
    await refused([gate('n'), replace('c2')], errors.locked)
    await system([gate('n'), { ...replace('c1'), expectRows: 1 }, { sql: "UPDATE note SET label='chained' WHERE changes()=1" }])
    expect(await env.DB.prepare('SELECT label FROM note').first('label')).toBe('chained')
  })

  it('refuses CRUD writes of either side, rolls back their audit event and allows the next one', async () => {
    const app = await setup()
    const before = await snapshot()
    const patch = (path: string, data: object) => request(app, path, 'PATCH', data, 'owner-a', 'org-a', { 'If-Match': '1' })
    for (const [response, error] of [
      [await patch('/api/location/used', { client: 'c2' }), errors.locked],
      [await patch('/api/site/visited', { client: 'c2' }), errors.visit],
      [await patch('/api/visit/seen', { client: 'c2' }), errors.visit],
      [await request(app, '/api/visit', 'POST', { client: 'c2', site: 'visited' }, 'owner-a', 'org-a', { 'Idempotency-Key': 'visit' }), errors.visit],
    ] as const) expect([response.status, await response.json()]).toEqual([error.status, { error: error.code, detail: error.detail }])
    expect(await snapshot()).toEqual(before)
    expect((await patch('/api/location/free', { client: 'c2' })).status).toBe(200)
  })

  it('lets only one of two parallel writes to both sides through', async () => {
    for (const attempt of [0, 1, 2]) {
      const app = await setup()
      const results = await Promise.all([
        request(app, '/api/visit', 'POST', { client: 'c1', site: 'empty' }),
        request(app, '/api/site/empty', 'PATCH', { client: 'c2' }, 'owner-a', 'org-a', { 'If-Match': '1' }),
      ])
      const statuses = results.map(response => response.status)
      expect(statuses.filter(status => status === 422), `equality attempt ${attempt}: ${statuses}`).toHaveLength(1)
      const locked = await Promise.all([
        request(app, '/api/booking', 'POST', { client: 'c1', location: 'free' }),
        request(app, '/api/location/free', 'PATCH', { client: 'c2' }, 'owner-a', 'org-a', { 'If-Match': '1' }),
      ])
      const codes = locked.map(response => response.status)
      // Whichever commits second is refused: the booking by equality, the change by the lock.
      expect([[201, 409], [422, 200]], `lock attempt ${attempt}`).toContainEqual(codes)
      expect(await findEntityRuleViolations(env.DB, config)).toEqual([])
    }
  })

  it('refuses a local seed whose records disagree', async () => {
    await setup()
    const seed = (client: string) => env.DB.batch(seedStatements(kernel().config, { organization: { id: 'org-a', name: 'A' }, records: [{ entity: 'visit', id: 'seeded', values: { client, site: 'visited' } }] }).map(sql => env.DB.prepare(sql)))
    await expect(seed('c2')).rejects.toThrow('workbase_')
    expect(await value('visit', 'seeded')).toBeNull()
    await seed('c1')
    expect(await value('visit', 'seeded')).toBe('c1')
  })
})

it('lists stored rows that break ref_equality without changing anything', async () => {
  await setupTables(config)
  await dropConstraintTriggers()
  for (const sql of rows) await env.DB.prepare(sql).run()
  expect(await findEntityRuleViolations(env.DB, config)).toEqual([])
  await env.DB.prepare("UPDATE site SET client='c2' WHERE id='visited'").run()
  await env.DB.prepare("UPDATE booking SET client=NULL WHERE id='held'").run()
  const before = await snapshot()
  expect(await findEntityRuleViolations(env.DB, config)).toEqual([
    { entity: 'booking', id: 'held', organizationId: 'org-a', rules: ['ref_equality:location_client'] },
    { entity: 'visit', id: 'seen', organizationId: 'org-a', rules: ['ref_equality:site_client'] },
  ])
  expect(await snapshot()).toEqual(before)
})

it('adds no statements to writes of entities without these constraints', () => {
  const statements: GuardedStatement[] = ['note', 'clients'].flatMap(table => [
    { sql: `INSERT INTO ${table} (id) VALUES ('x')` },
    { sql: `INSERT OR REPLACE INTO ${table} (id) VALUES ('x')` },
    { sql: `UPDATE ${table} SET id='y' WHERE id='x'` },
    { sql: `DELETE FROM ${table} WHERE id='x'` },
  ])
  // Adding a referring row can never break a lock, and removing one cannot either.
  statements.push({ sql: "DELETE FROM booking WHERE id='x'" }, { sql: "DELETE FROM location WHERE id='x'" })
  const plan: AtomicPlan = { rules: [{ name: 'plain', statements }], result: { status: 200, body: {} }, event: { entity: 'note', entityId: 'x', operation: 'note.written' } }
  const compiled = (rules: AtomicPlan['rules']) => compile({ runId: 'run', rules })
  expect(compiled(attachEntityRules(kernel(), plan).rules)).toEqual(compiled(plan.rules))
})
