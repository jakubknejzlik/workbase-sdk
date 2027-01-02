import { env } from 'cloudflare:workers'
import { reset } from 'cloudflare:test'
import { beforeEach, expect, it } from 'vitest'
import { defineConfig, bindSchemaLock, defineEntity, accountLink, defineAccess } from '../src/schema'
import { accessDiagnostics, accessEntities, accessSystemActions, type EntityAccess } from '../src/access'
import { schemaLock } from '../src/migrations/schema-lock'
import { bootstrap } from '@workbasehq/test-support/bootstrap'
import { createApp } from '../src/app'
import { sha256 } from '../src/crypto'
import { identity } from '@workbasehq/plugins/identity'
import { localAuth } from '@workbasehq/plugins/local-auth'
import { legacyPermissions } from '@workbasehq/plugins/permissions'

const all = { read: 'allow', create: 'allow', update: 'allow', delete: 'allow' } as const
const owned = { where: { use: 'owned' } }
const ownAccount = { where: { use: 'own_account' } }
/** The README ownership example. */
const ownerAccess: EntityAccess = { admin: all, staff: { read: ownAccount, create: ownAccount, update: ownAccount, delete: 'deny' } }
const recordAccess: EntityAccess = { admin: all, staff: { read: 'allow', create: owned, update: owned, delete: 'deny' } }
/** The reported mistake: the linked entity is read-only for the role. */
const readOnlyOwner: EntityAccess = { admin: all, staff: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' } }

function config(worker = ownerAccess, report = recordAccess, predicates: Record<string, Record<string, unknown>> = {}) {
  const result = defineConfig({ id: 'ownership_test', roles: ['admin', 'staff'], organizationOwnerRole: 'admin', languages: ['en'],
    plugins: [identity, localAuth, legacyPermissions], interactive: false,
    entities: {
      worker: defineEntity({ fields: { name: { type: 'text', required: true }, user: accountLink() },
        relations: { reports: { entity: 'report', field: 'owner', many: true } }, access: worker }),
      report: defineEntity({ fields: { title: { type: 'text', required: true }, owner: { type: 'ref', entity: 'worker', required: true } },
        relations: { owner_record: { entity: 'worker', field: 'owner' } }, access: report }),
    },
    access: defineAccess({ roles: Object.fromEntries(['admin', 'staff'].map(role => [role, { system: Object.fromEntries(accessSystemActions.map(action => [action, 'allow'])) }])),
      entities: Object.fromEntries(accessEntities.map(entity => [entity, { admin: all, staff: 'deny' }])),
      predicates: { own_account: { user: { eq: '$actor.id' } }, owned: { owner_record: { user: { eq: '$actor.id' } } }, ...predicates },
    }),
  })
  return bindSchemaLock(result, schemaLock(result))
}
const found = (selected: ReturnType<typeof config>) => accessDiagnostics(selected).map(({ entity, role, operation, related }) => `${entity}.${role}.${operation}>${related}`)

async function setup(selected = config()) {
  await reset()
  await bootstrap(env.DB, selected)
  await env.DB.exec("INSERT INTO organizations VALUES ('org-a','A');")
  for (const id of ['staff', 'other']) {
    await env.DB.prepare('INSERT INTO users (id,email,password_hash,salt,organization_id,name,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id, `${id}@example.test`, 'x', 'x', 'org-a', id, 'staff', 'now', 'now').run()
    await env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind(id, id, `${id}@example.test`, 'now', 'now').run()
    await env.DB.prepare('INSERT INTO memberships VALUES (?,?,?)').bind(id, 'org-a', 'staff').run()
    await env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256(`synthetic-${id}`), id, new Date(Date.now() + 86400000).toISOString()).run()
    await env.DB.prepare('INSERT INTO worker (id,organization_id,name,user,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(`worker-${id}`, 'org-a', id, id, 'now', 'now').run()
    await env.DB.prepare('INSERT INTO report (id,organization_id,title,owner,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(`report-${id}`, 'org-a', id, `worker-${id}`, 'now', 'now').run()
  }
  const app = createApp(selected, { DB: env.DB, AUDIT_KV: env.AUDIT_KV, INTERNAL_TOKEN: 'synthetic-ownership-internal', IDENTITY: { baseURL: 'http://localhost', secret: 'synthetic-access-secret-at-least-32', localPassword: true } })
  return (path: string, method = 'GET', body?: object) => app.fetch(new Request(`http://localhost${path}`, { method,
    headers: { Authorization: 'Bearer synthetic-staff', 'X-Organization-Id': 'org-a', 'Content-Type': 'application/json', 'If-Match': '1' }, ...(body ? { body: JSON.stringify(body) } : {}) }))
}
const title = (id: string) => env.DB.prepare('SELECT title FROM report WHERE id=?').bind(id).first('title')
beforeEach(async () => { await reset() })

it('reports writes through a linked record whose entity does not allow the same operation, which are refused', async () => {
  const selected = config(readOnlyOwner)
  expect(found(selected)).toEqual(['report.staff.create>worker', 'report.staff.update>worker'])
  const [diagnostic] = accessDiagnostics(selected)
  expect(diagnostic.source).toBe('entities.report.access.staff.create')
  expect(diagnostic.message).toBe('Access rule can never match: create on report for role staff goes through related entity worker, which does not allow create for role staff. A relation is checked with the same operation.')
  const request = await setup(selected)
  expect((await request('/api/report/report-staff')).status).toBe(200)
  expect((await request('/api/report', 'POST', { title: 'new', owner: 'worker-staff' })).status).toBe(403)
  expect((await request('/api/report/report-staff', 'PATCH', { title: 'changed' })).status).not.toBe(200)
  expect(await title('report-staff')).toBe('staff')
})
it('the ownership example allows read, create and update of own records without a diagnostic', async () => {
  const selected = config()
  expect(accessDiagnostics(selected)).toEqual([])
  const request = await setup(selected)
  expect((await request('/api/report/report-staff')).status).toBe(200)
  expect((await request('/api/report', 'POST', { title: 'new', owner: 'worker-staff' })).status).toBe(201)
  expect((await request('/api/report/report-staff', 'PATCH', { title: 'changed' })).status).toBe(200)
  expect(await title('report-staff')).toBe('changed')
  // Allowing create on the linked entity does not let the role create a linked record of its own.
  expect((await request('/api/worker', 'POST', { name: 'extra' })).status).toBe(403)
})
it('the ownership example refuses writes of records of another owner', async () => {
  const request = await setup()
  expect((await request('/api/report', 'POST', { title: 'forged', owner: 'worker-other' })).status).toBe(403)
  expect((await request('/api/report/report-other', 'PATCH', { title: 'changed' })).status).toBe(404)
  expect((await request('/api/report/report-staff', 'PATCH', { owner: 'worker-other' })).status).toBe(403)
  expect((await request('/api/worker/worker-other', 'PATCH', { name: 'changed' })).status).toBe(404)
  expect(await title('report-other')).toBe('other')
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM report').first('count')).toBe(2)
  expect(await env.DB.prepare('SELECT owner FROM report WHERE id=?').bind('report-staff').first('owner')).toBe('worker-staff')
})
it('covers delete, missing grants and rules that are blocked only transitively', () => {
  expect(found(config(ownerAccess, { admin: all, staff: { read: 'allow', create: 'none', update: 'deny', delete: owned } }))).toEqual(['report.staff.delete>worker'])
  expect(found(config({ admin: all, staff: 'none' }))).toEqual(['report.staff.create>worker', 'report.staff.update>worker'])
  // worker.update goes through report, whose own rule goes back to nothing writable on users.
  const viaUsers = { admin: all, staff: { read: 'allow', create: 'deny', update: { where: { user_account: { id: { eq: '$actor.id' } } } }, delete: 'deny' } } as const
  expect(found(config(viaUsers, { admin: all, staff: { read: 'allow', create: 'deny', update: owned, delete: 'deny' } })))
    .toEqual(['report.staff.update>users', 'worker.staff.update>users'])
})
it('reports only rules that cannot match once negations and alternatives are evaluated', () => {
  const blocked = { use: 'owned' }
  const where = (filter: Record<string, unknown>) => found(config(readOnlyOwner, { admin: all, staff: { read: 'allow', create: 'deny', update: { where: filter }, delete: 'deny' } }))
  const reported = ['report.staff.update>worker']
  expect(where({ not: blocked })).toEqual([])
  expect(where({ not: { not: blocked } })).toEqual(reported)
  expect(where({ or: [blocked, { title: { eq: 'open' } }] })).toEqual([])
  expect(where({ or: [blocked, blocked] })).toEqual(reported)
  expect(where({ and: [blocked, { title: { eq: 'open' } }] })).toEqual(reported)
  expect(where({ not: { and: [blocked, { title: { eq: 'open' } }] } })).toEqual([])
  expect(where({ not: { or: [blocked, { title: { eq: 'open' } }] } })).toEqual([])
  // Without a relation the rule is not this mistake.
  expect(where({ title: { in: [] } })).toEqual([])
  expect(where({ and: [{ title: { in: [] } }, { not: blocked }] })).toEqual([])
})
it('treats none and some quantifiers of a blocked relation as their runtime values', () => {
  const worker = (filter: Record<string, unknown>) => found(config({ admin: all, staff: { read: 'allow', create: 'deny', update: { where: filter }, delete: 'deny' } },
    { admin: all, staff: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' } }))
  expect(worker({ reports: { some: { title: { eq: 'open' } } } })).toEqual(['worker.staff.update>report'])
  expect(worker({ reports: { none: { title: { eq: 'open' } } } })).toEqual([])
  expect(worker({ not: { reports: { none: { title: { eq: 'open' } } } } })).toEqual(['worker.staff.update>report'])
})
