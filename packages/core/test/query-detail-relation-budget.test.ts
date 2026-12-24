import { beforeEach, expect, it } from 'vitest'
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
const config = defineInstance({ ...sample, entities: { ...sample.entities,
  ...Object.fromEntries(names.map(name => [name, { displayField: 'name', fields: { name: { type: 'string', required: true } } }])),
  cases: { displayField: 'title', fields: { title: { type: 'string', required: true }, ...Object.fromEntries(names.map(name => [`${name}_id`, { type: 'ref', entity: name }])) },
    relations: Object.fromEntries(names.map(name => [name, { entity: name, field: `${name}_id` }])) },
} })
const kernel = new KernelRegistry(config)
const include = Object.fromEntries(names.map(name => [name, { select: ['id', 'name'], limit: 10 }]))
const base = { entity: 'cases', limit: 1, select: ['id', 'title', ...refs], where: { id: { eq: 'case-a' } } }
let scope: any
const run = (input: unknown) => executeQuery(kernel, scope, env.DB, 'synthetic-query-secret-32-characters', input, { writeLog: () => {} })
beforeEach(async () => {
  await setup(config)
  const now = new Date().toISOString()
  await env.DB.batch([
    ...names.map((name, index) => env.DB.prepare(`INSERT INTO ${name} (id,organization_id,name,created_at,updated_at) VALUES (?,?,?,?,?)`).bind(`${name}-a`, 'org-a', `Name ${index}`, now, now)),
    env.DB.prepare(`INSERT INTO cases (id,organization_id,title,${refs.join(',')},created_at,updated_at) VALUES (?,?,?,${refs.map(() => '?').join(',')},?,?)`).bind('case-a', 'org-a', 'Case', ...names.map(name => `${name}-a`), now, now),
  ])
  scope = await requireScope(await resolveActor(new Request('http://localhost', { headers: { Authorization: 'Bearer synthetic-owner-a' } }), { DB: env.DB, EVENTS_QUEUE: env.EVENTS_QUEUE, AUDIT_KV: env.AUDIT_KV, INTERNAL_TOKEN: env.INTERNAL_TOKEN, IDENTITY: { baseURL: 'http://localhost', secret: 'synthetic-workbase-test-secret-at-least-32', localPassword: true } } as any, kernel.config), 'org-a', kernel.config)
})

it('the original 7 include + 7 labels body stays rejected with relations 14', async () => {
  const body = { ...base, include, labels: refs }
  expect(validateQuery(kernel, scope, body).cost.relations).toBe(14)
  await expect(run(body)).rejects.toMatchObject({ code: 'query_too_expensive' })
  expect(L.relations).toBe(8)
})
it.each<[string, any, number]>([['labels only (separate relations)', { ...base, labels: refs }, 7], ['includes only (inlined relations)', { ...base, include }, 7]])('%s executes within the relation budget with display values', async (_, body, relations) => {
  expect(validateQuery(kernel, scope, body).cost.relations).toBe(relations)
  const row = (await run(body)).data[0]
  if (body.labels) for (const field of refs) expect(row.__labels[field]).toMatchObject({ status: 'ok' })
  else for (const [index, name] of names.entries()) expect(row[name]).toMatchObject({ name: `Name ${index}` })
})
