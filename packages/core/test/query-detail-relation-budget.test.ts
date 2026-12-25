import { beforeEach, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import sample from './fixtures/sample/config'
import { defineInstance } from '../src/config'
import { KernelRegistry } from '../src/kernel/registry'
import { resolveActor, requireScope } from '../src/authorization'
import { executeQuery } from '../src/query/executor'
import { validateQuery } from '../src/query/schema'
import { QUERY_LIMITS as L } from '../src/query/limits'
import { ApiError } from '../src/errors'
import { setup } from '@workbasehq/test-support/helpers'

// One entity with 7 to-one refs and 7 matching relations, as in the observed consumer shape.
const names = Array.from({ length: 7 }, (_, index) => `lookup${index}`)
const refs = names.map(name => `${name}_id`)
const newEntities = ['cases', ...names]
const config = defineInstance({ ...sample,
  // The synthetic entities get grants for every sample role, so Staff-like (viewer) and owner scopes both read them.
  permissions: Object.fromEntries(Object.entries(sample.permissions).map(([role, grants]) => [role, { ...grants, ...Object.fromEntries(newEntities.map(entity => [entity, role === 'viewer' ? ['read'] : ['read', 'create', 'update', 'delete']])) }])),
  policies: { ...sample.policies, ...Object.fromEntries(newEntities.map(entity => [entity, Object.fromEntries(sample.roles.map(role => [role, 'all' as const]))])) },
  entities: { ...sample.entities,
  ...Object.fromEntries(names.map(name => [name, { displayField: 'name', fields: { name: { type: 'string', required: true } } }])),
  cases: { displayField: 'title', fields: { title: { type: 'string', required: true }, ...Object.fromEntries(names.map(name => [`${name}_id`, { type: 'ref', entity: name }])) },
    relations: Object.fromEntries(names.map(name => [name, { entity: name, field: `${name}_id` }])) },
} })
const kernel = new KernelRegistry(config)
const include = Object.fromEntries(names.map(name => [name, { select: ['id', 'name'], limit: 10 }]))
const base = { entity: 'cases', limit: 1, select: ['id', 'title', ...refs], where: { id: { eq: 'case-a' } } }
type Scope = Awaited<ReturnType<typeof requireScope>>
const scopeFor = async (token: string) => requireScope(await resolveActor(new Request('http://localhost', { headers: { Authorization: `Bearer ${token}` } }), { DB: env.DB, EVENTS_QUEUE: env.EVENTS_QUEUE, AUDIT_KV: env.AUDIT_KV, INTERNAL_TOKEN: env.INTERNAL_TOKEN, IDENTITY: { baseURL: 'http://localhost', secret: 'synthetic-workbase-test-secret-at-least-32', localPassword: true } } as unknown as Parameters<typeof resolveActor>[1], kernel.config), 'org-a', kernel.config)
const run = (scope: Scope, input: unknown) => executeQuery(kernel, scope, env.DB, 'synthetic-query-secret-32-characters', input, { writeLog: () => {} })
beforeEach(async () => {
  await setup(config)
  const now = new Date().toISOString()
  await env.DB.batch([
    ...names.map((name, index) => env.DB.prepare(`INSERT INTO ${name} (id,organization_id,name,created_at,updated_at) VALUES (?,?,?,?,?)`).bind(`${name}-a`, 'org-a', `Name ${index}`, now, now)),
    env.DB.prepare(`INSERT INTO cases (id,organization_id,title,${refs.join(',')},created_at,updated_at) VALUES (?,?,?,${refs.map(() => '?').join(',')},?,?)`).bind('case-a', 'org-a', 'Case', ...names.map(name => `${name}-a`), now, now),
  ])
})

// Staff-like: restricted read-only role; Admin/owner-like: full role. Both run the query the console now generates.
const roles: [string, string][] = [['Staff-like (viewer)', 'synthetic-viewer-a'], ['Admin/owner-like (owner)', 'synthetic-owner-a']]
describe.each(roles)('%s', (_, token) => {
  it('the original 7 include + 7 labels body stays rejected with relations 14', async () => {
    const scope = await scopeFor(token)
    const body = { ...base, include, labels: refs }
    expect(() => validateQuery(kernel, scope, body)).toThrow(expect.objectContaining({ code: 'query_too_expensive', cost: expect.objectContaining({ relations: 14 }) }))
    await expect(run(scope, body)).rejects.toMatchObject({ code: 'query_too_expensive' })
    expect(L.relations).toBe(8)
  })
  it('labels only (separate relations) executes within the relation budget with display values', async () => {
    const scope = await scopeFor(token)
    const body = { ...base, labels: refs }
    expect(validateQuery(kernel, scope, body).cost.relations).toBe(7)
    const row = (await run(scope, body)).data[0]
    for (const field of refs) expect(row.__labels[field]).toMatchObject({ status: 'ok' })
  })
  it('includes only (inlined relations) executes within the relation budget with display values', async () => {
    const scope = await scopeFor(token)
    const body = { ...base, include }
    expect(validateQuery(kernel, scope, body).cost.relations).toBe(7)
    const row = (await run(scope, body)).data[0]
    for (const [index, name] of names.entries()) expect(row[name]).toMatchObject({ name: `Name ${index}` })
  })
})
