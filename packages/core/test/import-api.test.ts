import { env } from 'cloudflare:workers'
import { reset } from 'cloudflare:test'
import { beforeEach, expect, it } from 'vitest'
import { request, json, runtime } from '@workbasehq/test-support/helpers'
import { bootstrap } from '../../test-support/src/bootstrap'
import { createApp } from '../src/app'
import { sha256 } from '../src/crypto'
import { defineAccess, defineConfig, defineEntity, bindSchemaLock, accessEntities, accessSystemActions } from '../src/schema'
import { schemaLock } from '../src/migrations/schema-lock'
import { listV2Config } from '../../frontend-console/e2e/runtime/list-v2-config'
import { ImportController, type ImportHost } from '../../console-generated/src/import-controller'
import { importDefinition, normalizeImport, autoMapping } from '../../console-generated/src/import-model'
import { parseCsv } from '../../console-generated/src/import-csv'
import type { Capabilities, Model, ReadQuery } from '../../console-generated/src/read'

let app: ReturnType<typeof createApp>
const all = { read: 'allow', create: 'allow', update: 'allow', delete: 'allow' } as const
function variant(options: { commandsOnly?: boolean; policy?: boolean; mask?: boolean } = {}) {
  const config = defineConfig({ id: 'synthetic_csv_api', languages: ['en', 'cs'], interactive: true, roles: ['admin', 'staff', 'member', 'export_reader'], organizationOwnerRole: 'admin', plugins: listV2Config.plugins,
    entities: {
      worker: defineEntity({ displayField: 'name', commandsOnly: options.commandsOnly, fields: listV2Config.entities.worker.fields,
        access: { admin: { ...all, ...(options.mask ? { read: { where: {}, fields: ['id', 'version', 'name'] } } : {}), ...(options.policy ? { create: { where: { status: { eq: 'active' } } }, update: { where: { status: { eq: 'active' } } } } : {}) }, staff: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' }, member: 'deny', export_reader: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' } } }),
      team: defineEntity({ displayField: 'name', fields: { name: { type: 'string', required: true } }, access: { admin: all, staff: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' }, member: 'deny', export_reader: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' } } }),
    }, access: defineAccess({ accountLinks: { worker: { invitationRole: 'staff' } }, predicates: {},
      roles: Object.fromEntries(['admin', 'staff', 'member', 'export_reader'].map(role => [role, { system: Object.fromEntries(accessSystemActions.map(action => [action, role === 'admin' ? 'allow' : 'deny'])) }])),
      entities: Object.fromEntries(accessEntities.map(entity => [entity, { admin: all, staff: 'deny', member: 'deny', export_reader: 'deny' }])),
    }),
  })
  return bindSchemaLock(config, schemaLock(config))
}
beforeEach(async () => {
  await reset(); await bootstrap(env.DB, listV2Config); app = createApp(listV2Config, runtime())
  await env.DB.exec("INSERT INTO organizations VALUES ('org-a','Synthetic A'),('org-b','Synthetic B')")
  for (const role of ['admin', 'staff', 'member', 'export_reader']) {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users (id,organization_id,email,name,role,created_at,updated_at) VALUES (?,'org-a',?,?,?,'now','now')").bind(role, `${role}@example.test`, role, role),
      env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind(role, role, `${role}@example.test`, 'now', 'now'),
      env.DB.prepare("INSERT INTO identities VALUES (?,'local','local',?,'now')").bind(role, role),
      env.DB.prepare("INSERT INTO memberships VALUES (?,'org-a',?)").bind(role, role),
      env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256(`synthetic-${role}`), role, '2099-01-01T00:00:00.000Z'),
    ])
  }
  await env.DB.exec("INSERT INTO team (id,organization_id,name,created_at,updated_at) VALUES ('north','org-a','North','now','now'),('foreign','org-b','Foreign','now','now'); INSERT INTO worker (id,organization_id,name,status,created_at,updated_at) VALUES ('one','org-a','Before','active','now','now'),('foreign','org-b','Other','active','now','now')")
})
const send = (path: string, method: string, body?: unknown, role = 'admin', headers: Record<string, string> = {}) => request(app, path, method, body, role, 'org-a', headers)
async function counts() { return Promise.all(['worker', 'team', 'audit_outbox', 'idempotency_keys'].map(table => env.DB.prepare(`SELECT count(*) n FROM ${table}`).first<number>('n'))) }
async function importRun(entity: string, text: string, mode: 'create' | 'update' | 'mixed' = 'mixed') {
  const document = await json(await send('/o/org-a/console-model', 'GET'))
  const definition = importDefinition(document.model as Model, document.capabilities as Capabilities, entity)!
  expect(definition).toBeTruthy()
  const csv = parseCsv(new TextEncoder().encode(text), ',')
  const queries: ReadQuery[] = [], writes: { path: string; method: string; body: any; key?: string }[] = []
  let time = 0
  const host: ImportHost = { current: () => 'synthetic-a', refresh: async () => 'synthetic-a', now: () => time, wait: async ms => { time += ms },
    request: async query => { queries.push(query); const response = await send('/query', 'POST', query); expect(response.status).toBe(200); return json(response) },
    write: async (path, method, body, key, metadata) => { writes.push({ path, method, body, key }); const response = await send(path, method, body, 'admin', { ...(key ? { 'Idempotency-Key': key } : {}), ...(metadata?.correlationId ? { 'X-Correlation-Id': metadata.correlationId } : {}) }); const data = await json(response); if (!response.ok) throw { status: response.status, code: data.error }; return data },
  }
  const controller = new ImportController(definition, normalizeImport(csv, autoMapping(csv, definition), definition, mode), host)
  return { controller, queries, writes }
}
it('I01 real local Worker API: worker/team create and update, response and D1/audit readback', async () => {
  for (const entity of ['worker', 'team']) {
    const { controller, writes } = await importRun(entity, `id,name\n,New ${entity}\n${entity === 'worker' ? 'one' : 'north'},Changed ${entity}`)
    await controller.prepare(); expect(writes).toHaveLength(0)
    await controller.confirm(false)
    expect(controller.counts.succeeded).toBe(2)
    expect(writes.map(write => write.method)).toEqual(['POST', 'PATCH'])
    expect(writes[1].body).toEqual({ name: `Changed ${entity}`, version: 1 })
    expect(await env.DB.prepare(`SELECT name,version FROM ${entity} WHERE id=?`).bind(entity === 'worker' ? 'one' : 'north').first()).toEqual({ name: `Changed ${entity}`, version: 2 })
    expect(await env.DB.prepare(`SELECT count(*) n FROM audit_outbox WHERE json_extract(payload,'$.entity')=?`).bind(entity).first('n')).toBe(2)
    controller.discard()
  }
})
it.each(['staff', 'export_reader', 'member'])('I01 %s direct POST/PATCH remains denied for both entities with no mutations', async role => {
  const before = await counts()
  for (const entity of ['worker', 'team']) {
    expect((await send(`/api/${entity}`, 'POST', { name: 'Denied' }, role)).status).toBe(403)
    expect((await send(`/api/${entity}/${entity === 'worker' ? 'one' : 'north'}`, 'PATCH', { name: 'Denied', version: 1 }, role)).status).toBe(403)
  }
  expect(await counts()).toEqual(before)
})
it('I02 crafted metadata/readOnly/userLink and cross-org IDs cannot mutate', async () => {
  const before = await counts()
  for (const field of ['organization_id', 'created_at', 'updated_at', 'id', 'user']) {
    const response = await send('/api/worker', 'POST', { name: 'Injected', [field]: 'foreign' })
    expect([400, 403]).toContain(response.status)
  }
  expect((await send('/api/worker/foreign', 'PATCH', { name: 'Injected', version: 1 })).status).toBe(404)
  expect(await counts()).toEqual(before)
  const commands = createApp(variant({ commandsOnly: true }), runtime())
  expect((await request(commands, '/api/worker', 'POST', { name: 'No' }, 'admin')).status).toBe(405)
  expect((await request(commands, '/api/worker/one', 'PATCH', { name: 'No', version: 1 }, 'admin')).status).toBe(405)
  expect(await counts()).toEqual(before)
})
it('I02 synthetic worker pre/post-image policies reject with zero row/audit/key changes', async () => {
  app = createApp(variant({ policy: true }), runtime())
  const before = await counts()
  expect((await send('/api/worker', 'POST', { name: 'No', status: 'inactive' }, 'admin', { 'Idempotency-Key': 'policy-denied' })).status).toBe(403)
  expect((await send('/api/worker/one', 'PATCH', { status: 'inactive', version: 1 })).status).toBe(403)
  await env.DB.prepare("UPDATE worker SET status='inactive' WHERE id='one'").run()
  expect([403, 404]).toContain((await send('/api/worker/one', 'PATCH', { name: 'No', version: 1 })).status)
  expect(await counts()).toEqual(before)
  expect(await env.DB.prepare("SELECT name,version FROM worker WHERE id='one'").first()).toEqual({ name: 'Before', version: 1 })
})
it('I03 dropped create response replay emits one audit/key; mismatch422 and version race are immutable', async () => {
  const create = () => send('/api/worker', 'POST', { name: 'Replay', team_id: 'north' }, 'admin', { 'Idempotency-Key': 'import-create-stable' })
  const first = await create(); expect(first.status).toBe(201)
  const row = await json(first), before = await counts()
  const replay = await create(); expect(replay.status).toBe(201); expect(await json(replay)).toEqual(row); expect(await counts()).toEqual(before)
  expect((await send('/api/worker', 'POST', { name: 'Different' }, 'admin', { 'Idempotency-Key': 'import-create-stable' })).status).toBe(422)
  expect(await counts()).toEqual(before)
  // A competing writer commits after preview; the frozen import still sends version 1.
  const results = [await send(`/api/worker/${row.id}`, 'PATCH', { name: 'Race A', version: 1 }), await send(`/api/worker/${row.id}`, 'PATCH', { name: 'Race B', version: 1 })]
  expect(results.map(response => response.status).sort()).toEqual([200, 409])
  expect(await env.DB.prepare('SELECT version FROM worker WHERE id=?').bind(row.id).first('version')).toBe(2)
  expect(await env.DB.prepare("SELECT count(*) n FROM audit_outbox WHERE json_extract(payload,'$.entity_id')=?").bind(row.id).first('n')).toBe(2)
})
it('I03 current mutation/replay response masks never expose hidden fields', async () => {
  app = createApp(variant({ mask: true }), runtime())
  const first = await send('/api/worker', 'POST', { name: 'Masked', code: 'SYNTHETIC_HIDDEN' }, 'admin', { 'Idempotency-Key': 'masked' })
  expect(first.status).toBe(201); const row = await json(first)
  expect(Object.keys(row).sort()).toEqual(['id', 'name', 'version'])
  expect(await env.DB.prepare('SELECT code FROM worker WHERE id=?').bind(row.id).first('code')).toBe('SYNTHETIC_HIDDEN')
  const replay = await send('/api/worker', 'POST', { name: 'Masked', code: 'SYNTHETIC_HIDDEN' }, 'admin', { 'Idempotency-Key': 'masked' })
  expect(await json(replay)).toEqual(row)
  const patch = await send(`/api/worker/${row.id}`, 'PATCH', { name: 'Masked update', version: 1 }); expect(patch.status).toBe(200)
  expect(Object.keys(await json(patch)).sort()).toEqual(['id', 'name', 'version'])
})
it('I01 U08 real /query preflight counts 101=2, 205=3, 1000=10, every ID checked without truncation', async () => {
  for (let offset = 0; offset < 1000; offset += 100) await env.DB.batch(Array.from({ length: 100 }, (_, i) => env.DB.prepare("INSERT INTO worker (id,organization_id,name,created_at,updated_at) VALUES (?,'org-a',?,'now','now')").bind(`batch-${offset + i}`, `Before ${offset + i}`)))
  for (const count of [101, 205, 1000]) {
    const { controller, queries, writes } = await importRun('worker', 'id,name\n' + Array.from({ length: count }, (_, i) => `batch-${i},After ${i}`).join('\n'), 'update')
    await controller.prepare()
    expect(queries).toHaveLength(Math.ceil(count / 100)); expect(controller.counts.pending).toBe(count); expect(writes).toHaveLength(0)
    console.log('UI4C_PREFLIGHT_MEASURED', JSON.stringify({ rows: count, queries: queries.length, batchSizes: queries.map(query => query.limit), checked: controller.rows.length, invalid: controller.counts.invalid, mutations: writes.length }))
    controller.discard()
  }
})
