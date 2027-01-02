import { env } from 'cloudflare:workers'
import { reset } from 'cloudflare:test'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { bootstrap } from '@workbasehq/test-support/bootstrap'
import { identity } from '@workbasehq/plugins/identity'
import { localAuth } from '@workbasehq/plugins/local-auth'
import { legacyPermissions } from '@workbasehq/plugins/permissions'
import { createOrganizations } from '@workbasehq/plugins/organizations'
import { members } from '@workbasehq/plugins/members'
import { mailOutbox } from '@workbasehq/plugins/mail-outbox'
import { consoleUI } from '@workbasehq/plugins/console'
import { createApp } from '../src/app'
import { sha256 } from '../src/crypto'
import { defineAccess, defineConfig, defineEntity, bindSchemaLock, accessEntities, accessSystemActions } from '../src/schema'
import { schemaLock } from '../src/migrations/schema-lock'
import { defineCommand } from '../src/commands'
import { defineAtomicOperation, executeAtomic } from '../src/execution/atomic'
import { coreExecutionContext, holdReleaseContext } from '../src/execution/context'
import { D1AtomicReader, D1AtomicStore } from '../src/execution/d1'
import type { GuardedStatement } from '../src/execution/types'
import { createWorkflowRegistry, D1WorkflowRuntime } from '../src/workflow-runtime'
import { KernelRegistry } from '../src/kernel/registry'
import { entityRuleAssertion, entityRules, findEntityRuleViolations } from '../src/entity-rules'
import { seedStatements } from '../src/local'
import type { WorkbasePlugin } from '../src/kernel/plugin'
import { createApi } from '../../mcp/src/data/client'
import { ImportController, type ImportHost } from '../../console-generated/src/import-controller'
import { importDefinition, normalizeImport, autoMapping } from '../../console-generated/src/import-model'
import { parseCsv } from '../../console-generated/src/import-csv'
import type { Capabilities, Model } from '../../console-generated/src/read'

// Synthetic values per declared rule. `stored` is the row every update starts from.
const stored = { name: 'Item', status: 'open', flag: true, low: 1, high: 5 }
const bad = {
  enum: { values: { status: 'unknown' }, rule: 'status' },
  bool: { values: { flag: 2 }, rule: 'flag' },
  min: { values: { low: -1 }, rule: 'low' },
  check: { values: { low: 9 }, rule: 'low <= high' },
} as const
const kinds = Object.keys(bad) as (keyof typeof bad)[]
const fields = ['name', 'status', 'flag', 'low', 'high'] as const
const value = z.union([z.string(), z.number(), z.null()])
const input = z.strictObject({ id: z.string(), name: value.optional(), status: value.optional(), flag: value.optional(), low: value.optional(), high: value.optional() })
const done = (id: string) => ({ result: { status: 200, body: { id } }, event: { entity: 'item', entityId: id, operation: 'item.written' } })

// Commands write their own SQL, so nothing but the SDK's rule assertion sees their values.
const set = defineCommand({ name: 'item/set', permission: { entity: 'item', operation: 'update' }, input,
  plan: (ctx, { id, ...values }) => {
    const keys = fields.filter(key => values[key] !== undefined)
    return { rules: [{ name: 'set', statements: [{ sql: `UPDATE item SET ${keys.length ? keys.map(key => `${key}=?`).join(',') : 'name=name'} WHERE id=? AND organization_id=?`,
      bindings: [...keys.map(key => values[key]!), id, ctx.scope.organizationId], expectRows: 1 }] }], ...done(id) }
  } })
const add = defineCommand({ name: 'item/add', permission: { entity: 'item', operation: 'create' }, input,
  plan: (ctx, values) => ({ rules: [{ name: 'add', statements: [{ sql: 'INSERT INTO item (id,organization_id,name,status,flag,low,high,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    bindings: [values.id, ctx.scope.organizationId, values.name ?? 'Added', values.status ?? null, values.flag ?? null, values.low ?? null, values.high ?? null, ctx.now, ctx.now], expectRows: 1 }] }], ...done(values.id) }) })
const bulk = defineCommand({ name: 'item/bulk', permission: { entity: 'item', operation: 'update' }, input: z.strictObject({ low: z.number() }),
  plan: (ctx, { low }) => ({ rules: [{ name: 'bulk', statements: [{ sql: 'UPDATE item SET low=? WHERE organization_id=?', bindings: [low, ctx.scope.organizationId], expectRows: '>=1' }] }], ...done('one') }) })
const commands = [set, add, bulk]

const all = { read: 'allow', create: 'allow', update: 'allow', delete: 'allow' } as const
function makeConfig() {
  const server: WorkbasePlugin = { name: 'rule-fixture', version: '1.0.0', commands }
  const config = defineConfig({ id: 'synthetic_entity_rules', languages: ['en'], interactive: true, roles: ['admin', 'staff'], organizationOwnerRole: 'admin',
    plugins: [identity, localAuth, legacyPermissions, members, createOrganizations(), mailOutbox(), consoleUI(), server], commands: commands.map(command => command.name),
    entities: { item: defineEntity({ displayField: 'name', checks: [{ left: 'low', op: '<=', right: 'high' }], actions: { apply: { command: 'item/set' } },
      fields: { name: { type: 'string', required: true }, status: { type: 'enum', values: ['open', 'closed'] }, flag: { type: 'bool' }, low: { type: 'int', min: 0 }, high: { type: 'int' } },
      access: { admin: all, staff: all } }) },
    access: defineAccess({ predicates: {},
      roles: Object.fromEntries(['admin', 'staff'].map(role => [role, { system: Object.fromEntries(accessSystemActions.map(action => [action, role === 'admin' ? 'allow' : 'deny'])) }])),
      entities: Object.fromEntries(accessEntities.map(entity => [entity, { admin: all, staff: 'deny' }])),
    }),
  })
  return bindSchemaLock(config, schemaLock(config))
}
const config = makeConfig()
const runtime = () => ({ DB: env.DB, EVENTS_QUEUE: env.EVENTS_QUEUE, AUDIT_KV: env.AUDIT_KV, INTERNAL_TOKEN: env.INTERNAL_TOKEN, IDENTITY: { baseURL: 'http://localhost', secret: 'synthetic-rules-secret-at-least-32', localPassword: true } })

const workflows = createWorkflowRegistry([{ name: 'item/flow', version: '1', input, steps: [{ id: 'write', operation: set, sideEffect: false,
  policy: { maxAttempts: 1, backoffMs: 1000, timeoutMs: 3000, deadlineMs: 60000 },
  run: ({ context, input }) => executeAtomic(set, input, context) }] }])

/** Rebuilds the entity table without its CHECK constraints, as a later step will. */
async function dropChecks() {
  const objects = (await env.DB.prepare("SELECT type,sql FROM sqlite_schema WHERE tbl_name='item' AND sql IS NOT NULL ORDER BY type DESC").all<{ type: string; sql: string }>()).results
  await env.DB.prepare('DROP TABLE item').run()
  for (const object of objects) {
    // Generated DDL differs from the rule text only in name quoting and the space in lists.
    let sql = object.sql.replaceAll('`', '"')
    for (const rule of entityRules(config, 'item')) {
      const check = `CHECK (${rule.sql.replace('(0,1)', '(0, 1)')})`
      sql = sql.split(`,\n  ${check}`).join('').split(` ${check}`).join('')
    }
    expect(sql).not.toContain('CHECK')
    await env.DB.prepare(sql).run()
  }
}
async function setup({ checks = false } = {}) {
  await reset()
  await bootstrap(env.DB, config)
  if (!checks) await dropChecks()
  await env.DB.exec("INSERT INTO organizations VALUES ('org-a','A'),('org-b','B')")
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id,organization_id,email,password_hash,salt,name,role,created_at,updated_at) VALUES ('admin','org-a','admin@example.test','x','x','Admin','admin','now','now')"),
    env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (\'admin\',\'Admin\',\'admin@example.test\',1,\'now\',\'now\')'),
    env.DB.prepare("INSERT INTO identities VALUES ('admin','local','local','admin','now')"),
    env.DB.prepare("INSERT INTO memberships VALUES ('admin','org-a','admin')"),
    env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256('synthetic-admin'), 'admin', '2099-01-01T00:00:00.000Z'),
  ])
  await insert('one')
  return createApp(config, runtime(), { workflows })
}
type App = Awaited<ReturnType<typeof setup>>
const insert = (id: string, values: Partial<Record<keyof typeof stored, unknown>> = {}) => {
  const row = { ...stored, ...values }
  return env.DB.prepare("INSERT INTO item (id,organization_id,name,status,flag,low,high,created_at,updated_at) VALUES (?,'org-a',?,?,?,?,?,'now','now')")
    .bind(id, row.name, row.status, typeof row.flag === 'boolean' ? Number(row.flag) : row.flag, row.low, row.high).run()
}
const send = (app: App, path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => app.request(`http://localhost${path}`, {
  method, headers: { Authorization: 'Bearer synthetic-admin', 'X-Organization-Id': 'org-a', 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
})
const snapshot = async () => Promise.all(['item', 'audit_outbox', 'idempotency_keys', 'atomic_assert'].map(table => env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().then(result => result.results)))
const refusal = (rule: string) => ({ error: 'constraint_conflict', detail: { entity: 'item', rule } })
async function refused(response: Response, rule: string) {
  expect({ status: response.status, body: await response.json() }).toEqual({ status: 409, body: refusal(rule) })
}

it.each([true, false])('keeps the status and code of each refusal (database CHECK present: %s)', async checks => {
  const app = await setup({ checks })
  for (const kind of kinds) {
    // CRUD validates single values before the write; only the two-field check reaches the batch.
    const crud = await send(app, '/api/item', 'POST', { ...stored, ...bad[kind].values })
    expect([crud.status, ((await crud.json()) as any).error]).toEqual(kind === 'check' ? [409, 'constraint_conflict'] : [400, 'validation_error'])
    const command = await send(app, '/commands/item/set', 'POST', { id: 'one', ...bad[kind].values })
    expect([command.status, ((await command.json()) as any).error]).toEqual([409, 'constraint_conflict'])
  }
})

it.each(kinds)('refuses a bad %s through CRUD, commands and a record action, leaving nothing behind', async kind => {
  const app = await setup()
  const { values, rule } = bad[kind]
  const before = await snapshot()
  const attempts: [string, string, unknown, Record<string, string>?][] = [
    ['/commands/item/set', 'POST', { id: 'one', ...values, idempotencyKey: 'set' }],
    ['/commands/item/add', 'POST', { id: 'two', high: 5, ...values, idempotencyKey: 'add' }],
    ['/api/item/one/actions/apply', 'POST', values],
  ]
  for (const [path, method, body, headers] of attempts) await refused(await send(app, path, method, body, headers), rule)
  for (const [path, method] of [['/api/item', 'POST'], ['/api/item/one', 'PATCH']]) {
    const response = await send(app, path, method, method === 'POST' ? { ...stored, ...values } : values, { 'Idempotency-Key': 'crud', 'If-Match': '1' })
    expect(response.status).toBe(kind === 'check' ? 409 : 400)
    if (kind === 'check') expect(await response.json()).toEqual(refusal(rule))
  }
  expect(await snapshot()).toEqual(before)
})

it.each(kinds)('refuses a bad %s in a workflow step with the same code as the database', async kind => {
  const codes: unknown[] = []
  for (const checks of [true, false]) {
    const app = await setup({ checks })
    const row = await env.DB.prepare('SELECT * FROM item').all()
    const started = await send(app, '/workflows/item/flow', 'POST', { id: 'one', ...bad[kind].values, idempotencyKey: 'flow' })
    expect(started.status).toBe(202)
    const { id } = await started.json() as { id: string }
    await new D1WorkflowRuntime(runtime(), new KernelRegistry(config).config, workflows).tick()
    codes.push(await env.DB.prepare('SELECT status,last_error_code FROM workflow_steps WHERE run_id=?').bind(id).first())
    expect((await env.DB.prepare('SELECT * FROM item').all()).results).toEqual(row.results)
    expect(await env.DB.prepare("SELECT count(*) n FROM audit_outbox WHERE json_extract(payload,'$.entity')='item'").first('n')).toBe(0)
    expect(await env.DB.prepare('SELECT count(*) n FROM idempotency_keys WHERE key LIKE ?').bind(`${id}:%`).first('n')).toBe(0)
  }
  expect(codes[0]).toMatchObject({ status: 'failed' })
  expect(codes[1]).toEqual(codes[0])
})

it.each(kinds)('refuses a bad %s through an import', async kind => {
  const app = await setup()
  const document = await (await send(app, '/o/org-a/console-model')).json() as any
  const definition = importDefinition(document.model as Model, document.capabilities as Capabilities, 'item')!
  const json = async (response: Response) => { const data = await response.json() as any; if (!response.ok) throw { status: response.status, code: data.error }; return data }
  for (const mode of ['create', 'update'] as const) {
    const before = await snapshot()
    let time = 0
    const statuses: number[] = []
    const host: ImportHost = { current: () => 'synthetic', refresh: async () => 'synthetic', now: () => time, wait: async ms => { time += ms },
      request: async query => json(await send(app, '/query', 'POST', query)),
      // The file is valid for the console's form rules; the bad value reaches the server as a stale model would send it.
      write: async (path, method, body, key) => {
        const response = await send(app, path, method, { ...body as object, ...bad[kind].values }, key ? { 'Idempotency-Key': key } : {})
        statuses.push(response.status)
        return json(response)
      },
    }
    // A partial update of `low` alone passes the console and breaks the stored pair.
    const text = mode === 'create' ? 'name,status,flag,low,high\nImported,open,true,1,5' : 'id,low\none,2'
    const controller = new ImportController(definition, normalizeImport(parseCsv(new TextEncoder().encode(text), ','), autoMapping(parseCsv(new TextEncoder().encode(text), ','), definition), definition, mode), host)
    await controller.prepare()
    await controller.confirm(false)
    expect(controller.counts.succeeded).toBe(0)
    expect(statuses).toEqual([kind === 'check' ? 409 : 400])
    expect(await snapshot()).toEqual(before)
    controller.discard()
  }
})

it.each(kinds)('refuses a bad %s through the data MCP', async kind => {
  const app = await setup()
  // workerd does not construct a request with the client's redirect: 'error'.
  const api = createApi({ WORKBASE_BASE_URL: 'http://localhost', WORKBASE_TOKEN: 'synthetic-admin', WORKBASE_ORG_ID: 'org-a' },
    async (url, init) => app.request(String(url), { ...init, redirect: 'manual' }))
  const { values } = bad[kind]
  const crud = kind === 'check' ? { code: 'constraint_conflict', status: 409 } : { code: 'validation_error', status: 400 }
  const before = await snapshot()
  await expect(api.call('create_record', { entity: 'item', data: { ...stored, ...values }, idempotencyKey: 'mcp' })).rejects.toMatchObject(crud)
  await expect(api.call('update_record', { entity: 'item', id: 'one', version: 1, data: values })).rejects.toMatchObject(crud)
  await expect(api.call('run_command', { name: 'item/set', input: { id: 'one', ...values } })).rejects.toMatchObject({ code: 'constraint_conflict', status: 409 })
  expect(await snapshot()).toEqual(before)
})

it('checks a partial update against the stored other field and lets null values pass', async () => {
  const app = await setup()
  await refused(await send(app, '/api/item/one', 'PATCH', { high: 0 }, { 'If-Match': '1' }), 'low <= high')
  const cleared = await send(app, '/api/item/one', 'PATCH', { high: null }, { 'If-Match': '1' })
  expect(cleared.status).toBe(200)
  expect((await send(app, '/api/item/one', 'PATCH', { low: 100 }, { 'If-Match': '2' })).status).toBe(200)
  expect((await send(app, '/commands/item/set', 'POST', { id: 'one', status: null, flag: null, low: null, high: -100 })).status).toBe(200)
  expect((await send(app, '/api/item', 'POST', { name: 'Only a name' })).status).toBe(201)
  expect((await send(app, '/commands/item/add', 'POST', { id: 'nulls' })).status).toBe(200)
  expect(await findEntityRuleViolations(env.DB, config)).toEqual([])
})

it('refuses a multi-row update with one bad row', async () => {
  const app = await setup()
  await insert('small', { high: 2 })
  const before = await snapshot()
  await refused(await send(app, '/commands/item/bulk', 'POST', { low: 3 }), 'low <= high')
  expect(await snapshot()).toEqual(before)
  expect((await send(app, '/commands/item/bulk', 'POST', { low: 2 })).status).toBe(200)
})

// Service plans (a workflow hold release) skip the row-policy dialect, so they may use shapes
// that users cannot.
function system(statements: GuardedStatement[], key?: string) {
  const operation = defineAtomicOperation({ name: 'item/system', permission: { entity: 'item', operation: 'update' }, input: z.strictObject({}),
    plan: () => ({ rules: [{ name: 'system', statements }], ...done('one') }) })
  const context = coreExecutionContext(new KernelRegistry(config).config, { actor: { type: 'service', id: 'system' }, organizationId: 'org-a', role: 'SYSTEM', correlationId: 'synthetic' }, new D1AtomicStore(env.DB), new D1AtomicReader(env.DB), key)
  return executeAtomic(operation, {}, holdReleaseContext(context, operation))
}
const columns = 'INSERT INTO item (id,organization_id,name,low,high,created_at,updated_at)'
const values = (id: string, low: number) => `('${id}','org-a','Row',${low},5,'now','now')`
const upsert = (id: string, low: number): GuardedStatement => ({ sql: `${columns} VALUES ${values(id, 0)} ON CONFLICT(id) DO UPDATE SET low=${low}` })

it('refuses bad upserts, replacing inserts, multi-row inserts and unrestricted updates of a service plan', async () => {
  await setup()
  await insert('two')
  const before = await snapshot()
  for (const statements of [
    [upsert('one', 9)],
    [{ sql: `INSERT OR REPLACE INTO item (id,organization_id,name,low,high,created_at,updated_at) VALUES ${values('one', 9)}` }],
    [{ sql: `${columns} VALUES ${values('a', 1)},${values('b', 9)},${values('c', 1)}` }],
    [{ sql: 'UPDATE item SET low=? WHERE organization_id=?', bindings: [9, 'org-a'] }],
    [{ sql: "UPDATE item SET id='moved',low=9 WHERE id='two'" }],
    [{ sql: `${columns} VALUES ${values('tail', 1)}` }, { sql: "UPDATE item SET low=9 WHERE id='tail'" }],
  ]) await expect(system(statements, 'system')).rejects.toMatchObject({ status: 409, code: 'constraint_conflict', detail: { entity: 'item', rule: 'low <= high' } })
  expect(await snapshot()).toEqual(before)
  await system([upsert('one', 3), { sql: `${columns} VALUES ${values('a', 1)},${values('b', 2)}` }])
  expect(await env.DB.prepare('SELECT count(*) n FROM item').first('n')).toBe(4)
})

it('leaves changes() chains of a plan intact around the rule capture', async () => {
  await setup()
  const chain = (first: string): GuardedStatement[] => [
    { sql: `${columns} SELECT 'x','org-a','Row',1,5,'now','now' WHERE NOT EXISTS (SELECT 1 FROM item WHERE id=?)`, bindings: [first] },
    { sql: `${columns} SELECT 'y','org-a','Row',1,5,'now','now' WHERE changes()=1` },
    { sql: "UPDATE item SET name='chained' WHERE id='y' AND changes()=1" },
    { sql: "UPDATE item SET name='counted' WHERE changes()=1 AND id='one'", expectRows: 1 },
  ]
  await expect(system(chain('one'))).rejects.toMatchObject({ code: 'rule_failed' })
  await system(chain('one').slice(0, 2))
  expect(await env.DB.prepare('SELECT count(*) n FROM item').first('n')).toBe(1)
  await system(chain('absent'))
  expect((await env.DB.prepare('SELECT id,name FROM item ORDER BY id').all()).results).toEqual([{ id: 'one', name: 'counted' }, { id: 'x', name: 'Row' }, { id: 'y', name: 'chained' }])
})

it('lets only one of two parallel updates through when together they break the check', async () => {
  for (const attempt of [0, 1, 2]) {
    const app = await setup()
    await env.DB.prepare("UPDATE item SET high=10 WHERE id='one'").run()
    const responses = await Promise.all([
      send(app, '/commands/item/set', 'POST', { id: 'one', low: 8 }),
      send(app, '/commands/item/set', 'POST', { id: 'one', high: 5 }),
    ])
    expect(responses.map(response => response.status).sort(), `attempt ${attempt}`).toEqual([200, 409])
    expect(await findEntityRuleViolations(env.DB, config)).toEqual([])
  }
})

it('lists stored violations of every organization without changing anything', async () => {
  await setup()
  await insert('broken', { status: 'unknown', flag: 2, low: -1, high: -2 })
  await insert('nulls', { status: null, flag: null, low: null, high: null })
  await env.DB.prepare("INSERT INTO item (id,organization_id,name,low,high,created_at,updated_at) VALUES ('other','org-b','Other',7,1,'now','now')").run()
  const before = await snapshot()
  expect(await findEntityRuleViolations(env.DB, config)).toEqual([
    { entity: 'item', id: 'broken', organizationId: 'org-a', rules: ['status', 'flag', 'low', 'low <= high'] },
    { entity: 'item', id: 'other', organizationId: 'org-b', rules: ['low <= high'] },
  ])
  expect(await snapshot()).toEqual(before)
  await env.DB.batch(Array.from({ length: 12 }, (_, i) => env.DB.prepare(`INSERT INTO item (id,organization_id,name,low,created_at,updated_at) WITH RECURSIVE n(v) AS (SELECT 1 UNION ALL SELECT v+1 FROM n WHERE v<50) SELECT 'p${i}-'||v,'org-a','Page',-1,'now','now' FROM n`)))
  expect(await findEntityRuleViolations(env.DB, config)).toHaveLength(602)
})

it('refuses a local seed whose record breaks a rule', async () => {
  await setup()
  const seed = (low: number) => env.DB.batch(seedStatements(new KernelRegistry(config).config, { organization: { id: 'org-a', name: 'A' }, records: [{ entity: 'item', id: 'seeded', values: { name: 'Seed', low, high: 5 } }] } as never).map(sql => env.DB.prepare(sql)))
  await expect(seed(9)).rejects.toThrow('workbase_entity_rule:item:')
  expect(await env.DB.prepare("SELECT count(*) n FROM item WHERE id='seeded'").first('n')).toBe(0)
  await seed(2)
  expect(await env.DB.prepare("SELECT low FROM item WHERE id='seeded'").first('low')).toBe(2)
})

it('asserts more rules than a flat expression could hold', async () => {
  await reset()
  const names = Array.from({ length: 90 }, (_, i) => `n${i}`)
  const wide = { entities: { wide: { fields: Object.fromEntries(names.map(name => [name, { type: 'int', min: 0, required: false }])), checks: names.slice(1).map(name => ({ left: 'n0', op: '<=', right: name })) } } } as never
  await env.DB.exec(`CREATE TABLE wide (id TEXT PRIMARY KEY, organization_id TEXT, ${names.map(name => `${name} INTEGER`).join(', ')})`)
  await env.DB.prepare("INSERT INTO wide (id,organization_id,n0,n89) VALUES ('w','org-a',2,1)").run()
  expect(await findEntityRuleViolations(env.DB, wide)).toEqual([{ entity: 'wide', id: 'w', organizationId: 'org-a', rules: ['n0 <= n89'] }])
  const assertion = entityRuleAssertion(wide, 'wide')!
  await expect(env.DB.prepare(`${assertion.before}1${assertion.after}`).all()).rejects.toThrow('workbase_entity_rule:wide:')
})
