import { beforeEach, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:workers'
import { reset } from 'cloudflare:test'
import { z } from 'zod'
import { identity } from '@workbasehq/plugins/identity'
import { localAuth } from '@workbasehq/plugins/local-auth'
import { members } from '@workbasehq/plugins/members'
import { legacyPermissions } from '@workbasehq/plugins/permissions'
import { consoleUI, consoleRegistry } from '@workbasehq/plugins/console'
import { createApp } from '../src/app'
import { defineInstance, Fn, Q, type InstanceConfig, type InstanceInput } from '../src/config'
import { defineCommand } from '../src/commands'
import { sha256 } from '../src/crypto'
import { initialSchema } from '../src/migrations/schema'
import { KernelRegistry } from '../src/kernel/registry'
import { tenancy } from '../src/kernel/adapters/tenancy'
import { publicConsoleResponse } from '../src/console'
import { workerAccessFixture } from './fixtures/worker-access'
import { loadActorProjection } from '../src/policies'
import { scopeOperations } from '../src/scope-operations'
import { validateQuery, fieldsFor } from '../src/query/schema'
import { listPredicate } from '../src/query/list-views'
import type { Scope } from '../src/types'
import { consoleModel } from '../src/console-model'
import { QUERY_LIMITS } from '../src/query/limits'
import { adaptConsoleModel } from '../../frontend-console/src/api/adapt-console-model'
import { detailPlan } from '../../console-generated/src/detail-plan'
import { accountLinkField, accountLinkRelation } from '../../console-generated/src/account-link'
import { projection, readQuery, readableRelations, separateRelations } from '../../console-generated/src/read'
import type { RuntimeOptions } from '../src/types'
import type { WorkflowDefinition } from '../src/execution/workflow'
import type { ConsoleModelContract } from '@workbasehq/core/console-contract'
import type { ConsoleEntityDisplay, ConsoleQuery } from '../src/console-contract'
import { planDetailLayout } from '../../console-generated/src/detail-layout-plan'
import type { ConsoleTwoStackSection } from '../src/console-contract'

const secret = 'SENSITIVE_CONSOLE_MODEL_CANARY'
const runtime = () => ({ DB: env.DB, AUDIT_KV: env.AUDIT_KV, IDENTITY: {
  baseURL: 'http://localhost', secret: 'synthetic-console-model-secret-at-least-32', localPassword: true,
} })
const plugins = [identity, localAuth, tenancy, legacyPermissions]
const empty = () => defineInstance({ id: 'previously_unknown_482', revision: 7, interactive: true, plugins, roles: ['owner', 'viewer'] })
function fixture() {
  return defineInstance({
    ...empty(), displayName: 'Neutral workspace', locale: 'cs', timeZone: 'Europe/Prague',
    enumLabels: { cs: { value_new: 'Nový', value_done: 'Hotový' } },
    entities: { specimens: {
      displayField: 'name',
      fields: {
        name: { type: 'string', required: true },
        note: { type: 'text' },
        enabled: { type: 'bool', required: true, default: false },
        count: { type: 'int', required: true, default: 0, min: 0 },
        ratio: { type: 'float', min: 0.25 },
        state: { type: 'enum', required: true, values: ['new', 'done'], default: 'new' },
        occurred_at: { type: 'datetime' },
        parent_id: { type: 'ref', entity: 'specimens' },
        lower: { type: 'int', required: true, default: 0 },
        upper: { type: 'int', required: true, default: 10 },
        secret: { type: 'string', sensitive: true, default: secret },
        nullable_default: { type: 'string', default: null },
        summary: { type: 'string', readOnly: true, default: 'server summary' },
      },
      relations: { parent: { entity: 'specimens', field: 'parent_id' }, children: { entity: 'specimens', field: 'parent_id', many: true } },
      checks: [{ left: 'lower', op: '<=', right: 'upper' }],
    } },
    permissions: { owner: { specimens: ['read', 'create', 'update', 'delete'] }, viewer: { specimens: ['read'] } },
    policies: { specimens: { owner: 'all', viewer: { where: {}, fields: ['name', 'state'] } } },
    ui: { defaultLanguage: 'cs', entities: { specimens: {
      list: { columns: ['name', 'state'], search: ['name'], views: [{ id: 'new_items', label: 'New items', where: { state: { eq: 'new' } } }] },
      form: { create: { fields: ['name'] }, edit: { fields: ['name', 'note'] } },
      sections: [{ id: 'main', label: 'Main fields', fields: ['name', 'note'] }],
    } } },
  })
}
let app: ReturnType<typeof createApp>
beforeEach(async () => { await reset() })
async function start(config = fixture(), options: RuntimeOptions = {}) {
  await env.DB.exec(initialSchema(config).replaceAll('\n', ' '))
  await new KernelRegistry(config, options).applyMigrations(env.DB)
  await env.DB.exec("INSERT INTO organizations VALUES ('org-a','Neutral A'),('org-b','Neutral B')")
  for (const role of ['owner', 'viewer']) {
    await env.DB.prepare('INSERT INTO users (id,email,password_hash,salt,created_at) VALUES (?,?,?,?,?)').bind(role, `${role}@example.test`, 'synthetic', 'synthetic', 'now').run()
    await env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind(role, role, `${role}@example.test`, 'now', 'now').run()
    await env.DB.prepare('INSERT INTO memberships VALUES (?,?,?)').bind(role, 'org-a', role).run()
    await env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256(`synthetic-model-${role}`), role, new Date(Date.now() + 86400000).toISOString()).run()
  }
  app = createApp(config, runtime(), options)
}
function request(path = '/o/org-a/console-model', role = 'owner', method = 'GET', body?: unknown) {
  return app.request(`http://localhost${path}`, { method, headers: {
    Authorization: `Bearer synthetic-model-${role}`, 'Content-Type': 'application/json', 'X-Organization-Id': 'org-a',
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
}
async function contract(role = 'owner') {
  const response = await request(undefined, role)
  expect(response.status).toBe(200)
  return await response.json() as ConsoleModelContract
}

it('empty config returns a usable versioned console model without a console plugin', async () => {
  await start(empty())
  const body = await contract()
  expect(body.contractVersion).toBe(2)
  expect(body.model).toMatchObject({ instance: 'previously_unknown_482', revision: 7, entities: {}, commands: [], workflows: [], locale: 'en', timeZone: 'UTC' })
  expect(body.capabilities.entities).toEqual({})
  expect(body.console).toBeNull()
})

it('an unfamiliar instance id with one entity supplies the generated read model and configured localization', async () => {
  await start()
  const body = await contract()
  expect(Object.keys(body.model.entities)).toEqual(['specimens'])
  expect(body.model).toMatchObject({ instance: 'previously_unknown_482', revision: 7, displayName: 'Neutral workspace', locale: 'cs', timeZone: 'Europe/Prague', enumLabels: { cs: { value_new: 'Nový' } } })
  expect(body.model.entities.specimens).toMatchObject({ displayField: 'name', listColumns: ['name', 'state'], listLimit: 30,
    routes: { list: '/o/$orgId/e/specimens', detail: '/o/$orgId/e/specimens/$id' },
    fields: { id: { type: 'string', readOnly: true }, version: { type: 'int', readOnly: true }, name: { operators: expect.arrayContaining(['eq', 'contains']) } },
    form: { create: { fields: ['name'] } }, sections: [{ id: 'main', label: 'Main fields', fields: ['name', 'note'] }],
    list: { views: [{ id: 'new_items', label: 'New items', where: { state: { eq: 'new' } } }] },
  })
  const text = JSON.stringify(body)
  expect(text).not.toMatch(/pluginConfig|backfillFrom|renameFrom|\$actor|predicate/)
})

it('required nullable default fields and validator constraints match actual create and partial update behavior', async () => {
  await start()
  const entity = (await contract()).model.entities.specimens
  expect(entity.fields.name).toMatchObject({ required: true, nullable: false })
  expect(entity.fields.note).toMatchObject({ required: false, nullable: true })
  expect(entity.fields.enabled.default).toBe(false)
  expect(entity.fields.count).toMatchObject({ default: 0, min: 0 })
  expect(entity.fields.nullable_default.default).toBeNull()
  const create = entity.writeSchema as any
  const update = entity.updateSchema as any
  expect(create.required).toEqual(['name'])
  expect(update.required ?? []).toEqual([])
  expect(create.additionalProperties).toBe(false)
  expect(create.properties.name).toMatchObject({ type: 'string', minLength: 1, maxLength: 2000 })
  expect(create.properties.note.anyOf).toContainEqual({ type: 'string', minLength: 1, maxLength: 100000 })
  expect(create.properties.count).toMatchObject({ type: 'integer', minimum: 0, default: 0 })
  expect(create.properties.ratio.anyOf).toContainEqual({ type: 'number', minimum: 0.25 })
  expect(create.properties.state.enum).toEqual(['new', 'done'])
  expect(create.properties.occurred_at.anyOf[0].format).toBe('date-time')
  for (const schema of [create, update]) expect(schema.properties).not.toHaveProperty('summary')
  expect(update.properties.count).not.toHaveProperty('default')
  for (const payload of [{}, { name: null }, { name: 'A', count: -1 }, { name: 'A', count: 1.5 }, { name: 'A', state: 'unknown' }]) {
    expect((await request('/api/specimens', 'owner', 'POST', payload)).status).toBe(400)
  }
  const created = await request('/api/specimens', 'owner', 'POST', { name: 'A', note: null })
  expect(created.status).toBe(201)
  const row = await created.json() as any
  expect(row).toMatchObject({ name: 'A', enabled: false, count: 0, state: 'new', note: null })
  const edited = await request(`/api/specimens/${row.id}`, 'owner', 'PATCH', { version: 1, count: 2 })
  expect(edited.status).toBe(200)
  expect(await edited.json()).toMatchObject({ name: 'A', count: 2, version: 2 })
})

it('one relation plus a cross-field constraint and planner indexes agree with the actual database', async () => {
  await start()
  const entity = (await contract()).model.entities.specimens
  expect(entity.relations.parent).toEqual({ entity: 'specimens', field: 'parent_id', cardinality: 'n:1' })
  expect(entity.relations.children).toEqual({ entity: 'specimens', field: 'parent_id', cardinality: '1:n', quantifiers: ['some', 'none'] })
  expect(entity.fields.parent_id).toMatchObject({ type: 'ref', entity: 'specimens', nullable: true })
  expect(entity.checks).toEqual([{ left: 'lower', op: '<=', right: 'upper' }])
  expect(entity.indexes).toEqual([
    { name: 'specimens_org_idx', fields: ['organization_id', 'id'], unique: false },
    { name: 'specimens_parent_id_idx', fields: ['organization_id', 'parent_id'], unique: false },
  ])
  for (const index of entity.indexes) {
    const columns = await env.DB.prepare(`PRAGMA index_info('${index.name}')`).all<{ name: string }>()
    expect(columns.results.map(column => column.name)).toEqual(index.fields)
  }
  const parent = await request('/api/specimens', 'owner', 'POST', { name: 'Parent' })
  const id = (await parent.json() as any).id
  expect((await request('/api/specimens', 'owner', 'POST', { name: 'Child', parent_id: id })).status).toBe(201)
  expect((await request('/api/specimens', 'owner', 'POST', { name: 'Bad range', lower: 20, upper: 10 })).status).toBe(409)
  expect((await request('/api/specimens', 'owner', 'POST', { name: 'Missing parent', parent_id: 'missing' })).status).toBe(409)
})

it('an unauthorized user gets no mutation or command grants and live membership changes take effect', async () => {
  await start()
  const body = await contract('viewer')
  expect(body.capabilities).toEqual(await (await request('/o/org-a/capabilities', 'viewer')).json())
  expect(body.capabilities.entities.specimens.operations).toEqual(['read'])
  expect(body.capabilities.entities.specimens.readable).toEqual(['id', 'name', 'state'])
  expect(body.capabilities.commands).toEqual([])
  const entity = body.model.entities.specimens
  expect(Object.keys(entity.fields)).toEqual(['id', 'name', 'state'])
  expect(entity.columns).toEqual(['name', 'state'])
  expect(entity.relations).toEqual({})
  expect(entity.checks).toEqual([])
  expect(entity.indexes).toEqual([])
  for (const schema of [entity.writeSchema, entity.updateSchema]) {
    expect(schema.properties).toEqual({})
    expect(schema.required ?? []).toEqual([])
  }
  expect((await request('/api/specimens', 'viewer', 'POST', { name: 'Forbidden' })).status).toBe(403)
  await env.DB.prepare("UPDATE memberships SET role='viewer' WHERE user_id='owner'").run()
  expect((await contract()).capabilities.entities.specimens.operations).toEqual(['read'])
  await env.DB.prepare("DELETE FROM memberships WHERE user_id='owner'").run()
  expect((await request()).status).toBe(403)
})

it('contract version field and private cache headers are present; anonymous and wrong-organization access fail', async () => {
  await start()
  const response = await request()
  expect((await response.json() as ConsoleModelContract).contractVersion).toBe(2)
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(response.headers.get('Vary')).toBe('Cookie, Authorization, X-Organization-Id')
  const anonymous = await app.request('http://localhost/o/org-a/console-model')
  expect(anonymous.status).toBe(401)
  expect(anonymous.headers.get('Cache-Control')).toBe('private, no-store')
  expect((await request('/o/org-b/console-model')).status).toBe(403)
  expect((await request('/o/org-a/console-model/unknown')).status).toBe(404)
  expect(await publicConsoleResponse(new Request('http://localhost/o/org-a/console-model'), runtime())).toBeUndefined()
})

it('sensitive defaults never enter the model and the anonymous schema keeps its existing sanitization', async () => {
  await start()
  expect(JSON.stringify(await contract())).not.toContain(secret)
  const response = await app.request('http://localhost/schema')
  const schema = await response.json() as any
  expect(schema.entities.specimens.fields.count).not.toHaveProperty('default')
  expect(JSON.stringify(schema)).not.toContain(secret)
})

const sharedSecretInput = z.object({ password: z.string().default(secret).describe(secret) }).meta({ id: 'shared_secret_input' })
const referencedPassword = z.string().meta({ sensitive: true, id: 'referenced_password' })
const command = defineCommand({
  name: 'specimens/mark', permission: { entity: 'specimens', operation: 'update' },
  ui: { label: { en: 'Mark specimen', cs: 'Označit vzorek' } },
  input: z.object({
    id: z.string().meta({ referenceEntity: 'specimens' }),
    amount: z.number().int().min(1).max(5).default(1),
    mode: z.literal('mark'), default: z.string().optional(),
    preset: z.object({ const: z.string(), examples: z.array(z.string()), sensitive: z.boolean(), default: z.string() })
      .default({ const: 'literal data', examples: ['example data'], sensitive: true, default: 'default data' }),
    secret: z.object({ value: z.string().default(secret).describe(secret) }).meta({ sensitive: true }),
    parentDefault: z.object({ password: z.string().meta({ sensitive: true }) }).default({ password: secret }),
    parentConst: z.object({ password: z.string().meta({ sensitive: true }) }).meta({ const: { password: secret } }),
    arrayDefault: z.array(z.object({ password: z.string().meta({ sensitive: true }) })).default([{ password: secret }]),
    unionDefault: z.union([z.object({ password: z.string().meta({ sensitive: true }) }), z.null()]).default({ password: secret }),
    referencedDefault: z.object({ password: referencedPassword }).default({ password: secret }),
    referencedSecret: sharedSecretInput.meta({ sensitive: true }), shared: sharedSecretInput,
  }),
  plan: () => ({ rules: [], result: { status: 200, body: {} }, event: { entity: 'specimens', entityId: 'test', operation: 'mark' } }),
})
const workflow: WorkflowDefinition = {
  name: 'specimens/review', version: '1', input: command.input.extend({ mode: z.literal('review') }),
  steps: [{ id: 'mark', operation: command, sideEffect: false,
    policy: { maxAttempts: 1, backoffMs: 0, timeoutMs: 100, deadlineMs: 1000 }, run: async () => ({}) }],
}
it('commands and workflows preserve input constraints and localized labels only when the current user can execute them', async () => {
  const config = defineInstance({ ...fixture(), commands: [command.name] })
  await start(config, { commands: new Map([[command.name, command]]), workflows: new Map([[workflow.name, workflow]]) })
  const owner = await contract()
  expect(owner.model.commands).toHaveLength(1)
  expect(owner.model.commands[0]).toMatchObject({ name: command.name, ui: { label: { en: 'Mark specimen', cs: 'Označit vzorek' } },
    inputSchema: { properties: { id: { referenceEntity: 'specimens' }, amount: { type: 'integer', minimum: 1, maximum: 5, default: 1 }, mode: { const: 'mark' }, default: { type: 'string' } } },
  })
  expect(owner.model.workflows).toMatchObject([{ name: workflow.name, version: '1', inputSchema: { properties: { mode: { const: 'review' } } } }])
  // Literal data objects are not schema nodes, even when their keys match keywords.
  expect((owner.model.commands[0].inputSchema as any).properties.preset.default).toEqual({
    const: 'literal data', examples: ['example data'], sensitive: true, default: 'default data',
  })
  expect(JSON.stringify(owner)).not.toContain(secret)
  for (const schema of [owner.model.commands[0].inputSchema, owner.model.workflows[0].inputSchema]) {
    const properties = schema.properties as Record<string, Record<string, unknown>>
    expect(properties.parentDefault).not.toHaveProperty('default')
    expect(properties.parentConst).not.toHaveProperty('const')
    expect(properties.arrayDefault).not.toHaveProperty('default')
    expect(properties.unionDefault).not.toHaveProperty('default')
    expect(properties.referencedDefault).not.toHaveProperty('default')
  }
  const viewer = await contract('viewer')
  expect(viewer.model.commands).toEqual([])
  expect(viewer.model.workflows).toEqual([])
  expect(viewer.capabilities.commands).toEqual([])
  expect(viewer.capabilities.workflows[workflow.name]).toEqual([])
  expect((await request('/commands/specimens/mark', 'viewer', 'POST', { id: 'anything' })).status).toBe(403)
})

it('recursive command and workflow root references cannot carry sensitive descendant defaults', async () => {
  const input = z.object({
    password: z.string().meta({ sensitive: true }),
    get child() { return input.optional().meta({ default: { password: secret }, const: { password: secret } }) },
  })
  const recursiveCommand = defineCommand({ name: command.name, permission: command.permission, input,
    plan: () => ({ rules: [], result: { status: 200, body: {} }, event: { entity: 'specimens', entityId: 'test', operation: 'mark' } }),
  })
  const recursiveWorkflow = { ...workflow, input }
  await start(defineInstance({ ...fixture(), commands: [command.name] }), {
    commands: new Map([[command.name, recursiveCommand]]), workflows: new Map([[workflow.name, recursiveWorkflow]]),
  })
  const body = await contract()
  for (const schema of [body.model.commands[0].inputSchema, body.model.workflows[0].inputSchema]) {
    expect((schema.properties as any).child).toEqual({ $ref: '#' })
  }
  expect(JSON.stringify(body)).not.toContain(secret)
})

it('the existing console provider supplies its scoped registry without a core dependency on its implementation', async () => {
  const config = fixture()
  await start(defineInstance({ ...config, plugins: [...plugins, consoleUI()] }))
  const body = await contract('viewer')
  expect(body.console?.navigation).toContainEqual(expect.objectContaining({ entity: 'specimens' }))
  expect(body.console?.entities.specimens.form).toEqual({})
  expect(body.console?.entities.specimens.sections).toEqual([{ id: 'main', label: 'Main fields', fields: ['name'] }])
})

// Raw JSON Schema metadata exercises reference spellings independently of Zod's emitter.
function referenceCanaries(canary: string) {
  return z.object({}).meta({
    $id: 'https://local.invalid/schema',
    properties: {
      anchored: { type: 'object', properties: { password: { $ref: '#private%5Fanchor' } }, default: { password: canary }, const: { password: canary }, description: canary },
      encoded: { type: 'object', properties: { password: { $ref: '#/%24defs/private%7E1value' } }, default: { password: canary }, const: { password: canary } },
      secretAlias: { $ref: '#/$defs/alias', sensitive: true },
      publicAlias: { $ref: '#/$defs/alias', description: canary },
      unresolved: { $ref: '#missing', default: canary, const: canary, enum: [canary], description: canary },
      external: { $ref: 'https://unavailable.invalid/schema', default: canary, description: canary },
      malformed: { $ref: '#/%ZZ', default: canary, description: canary },
      opaque: { type: 'string', unrecognized: { default: canary }, default: canary, description: canary },
      dynamic: { $dynamicRef: '#private_dynamic', default: canary, description: canary },
      ambiguous: { $ref: '#ambiguous', default: canary, description: canary },
      absolute: { $ref: 'https://local.invalid/schema#/$defs/public', default: 'safe absolute default' },
      privatePattern: { type: 'string', sensitive: true, pattern: canary },
      unknownFormat: { type: 'string', format: canary, default: canary },
      deniedReference: { type: 'string', referenceEntity: 'vaults', default: canary, description: canary, 'x-ui': { section: canary } },
      safe: { $ref: '#/$defs/public', default: 'safe default', description: 'Safe description', examples: [canary], 'x-ui': { kind: 'input', unrecognized: canary } },
    },
    $defs: {
      anchored: { $anchor: 'private_anchor', type: 'string', sensitive: true, default: canary, description: canary },
      'private/value': { type: 'string', sensitive: true, default: canary, description: canary },
      alias: { $ref: '#/$defs/alias_target', description: canary },
      alias_target: { type: 'string', default: canary, description: canary },
      dynamic_target: { $dynamicAnchor: 'private_dynamic', type: 'string', default: canary, description: canary },
      ambiguous_a: { $anchor: 'ambiguous', type: 'string', default: canary, description: canary },
      ambiguous_b: { $anchor: 'ambiguous', type: 'string', default: canary, description: canary },
      public: { type: 'string', enum: ['safe choice'] },
    },
  })
}

it.each([false, true])('whole response excludes private canaries with console provider=%s', async provider => {
  const canary = 'W27_WHOLE_RESPONSE_PRIVATE_84621'
  const base = fixture()
  const input = referenceCanaries(canary)
  const privateCommand = { ...command, input }
  const privateWorkflow = { ...workflow, input }
  const deniedQueries = [
    { labelWhere: { parent_id: { contains: canary } } },
    { search: { text: canary, fields: ['parent_id'] } },
    { orderBy: [{ field: 'parent_id', dir: 'asc' as const, label: true }] },
    { labels: ['parent_id'] },
    { where: { parent_id: { eq: canary } } },
    { orderBy: [{ field: 'parent_id', dir: 'asc' as const }] },
  ]
  const config = defineInstance({
    ...base, commands: [command.name], plugins: provider ? [...plugins, consoleUI(), {
      name: 'private-display', version: '1', requires: { console: '^1' },
      contributes: { console: {
        pages: [{ id: 'private_dependencies', path: '/private-dependencies', label: canary,
          widgets: deniedQueries.map((dependencies, index) => ({ id: `dependency_${index}`, kind: 'table' as const, label: canary,
            columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1, ...dependencies } })) }],
        entities: { specimens: {
          fields: { secret: { section: canary }, count: { signedBy: { field: 'state', negativeValue: canary } } },
          list: { views: [{ id: 'private_overlay', label: canary, where: { state: { eq: canary } } }] },
        } } } },
    }] : plugins,
    enumLabels: { en: { [canary]: canary }, cs: { [canary]: canary, [`value_${canary}`]: canary } },
    entities: {
      specimens: { ...base.entities.specimens, relations: { parent: { entity: 'vaults', field: 'parent_id' } }, displayField: 'state', fields: {
        ...base.entities.specimens.fields,
        state: { type: 'enum', required: true, sensitive: true, values: [canary], default: canary, ui: { section: canary } },
        secret: { type: 'string', sensitive: true, default: canary, ui: { section: canary } },
        count: { type: 'int', ui: { signedBy: { field: 'state', negativeValue: canary } } },
        parent_id: { type: 'ref', entity: 'vaults' },
      } },
      vaults: { displayField: 'private_hint', fields: { private_hint: { type: 'enum', values: [canary], default: canary, ui: { section: canary } } } },
    },
    permissions: { owner: { specimens: ['read', 'create', 'update'], vaults: ['read'] }, viewer: { specimens: ['read', 'create', 'update'] } },
    policies: { specimens: { owner: 'all', viewer: { where: {}, fields: ['name', 'count', 'parent_id'] } }, vaults: { owner: 'all', viewer: 'all' } },
    ui: { entities: {
      specimens: {
        list: { columns: ['name', 'state'], filter: { state: 'enum' }, sort: { state: false },
          views: [{ id: 'private', label: canary, where: { or: [{ name: { eq: 'public' } }, { state: { eq: canary } }] } }] },
        sections: [{ id: 'private_section', label: canary, fields: ['state'] }],
        detail: { groups: [{ id: 'private_group', label: canary, help: canary, fields: [{ field: 'state', help: canary }] }],
          summary: [{ field: 'name', when: { field: 'state', eq: canary }, help: canary }] },
      },
      vaults: { sections: [{ id: 'vault', label: canary, fields: ['private_hint'] }] },
    }, navigation: { groups: [{ id: 'private_group', label: canary }], items: [
      { id: 'private_view', entity: 'specimens', view: 'private', label: canary, group: 'private_group' },
      { id: 'owner_view', entity: 'specimens', roles: ['owner'], label: canary, group: 'private_group' },
      { id: 'vaults', entity: 'vaults', label: canary },
    ] } },
  })
  await start(config, { commands: new Map([[command.name, privateCommand]]), workflows: new Map([[workflow.name, privateWorkflow]]) })
  const body = await contract('viewer')
  expect(body.model.commands).toHaveLength(1)
  expect(body.model.workflows).toHaveLength(1)
  expect(body.capabilities.entities.specimens.operations).toEqual(['read', 'create', 'update'])
  for (const schema of [body.model.commands[0].inputSchema, body.model.workflows[0].inputSchema]) {
    const properties = schema.properties as any
    expect(properties.safe).toMatchObject({ $ref: '#/$defs/public' })
    for (const key of ['anchored', 'encoded', 'secretAlias', 'publicAlias', 'unresolved', 'external', 'malformed', 'opaque', 'dynamic', 'ambiguous', 'deniedReference', 'safe', 'absolute', 'privatePattern', 'unknownFormat']) {
      for (const literal of ['default', 'const', 'enum', 'description', 'examples', 'pattern']) expect(properties[key], key).not.toHaveProperty(literal)
    }
    expect(properties.unknownFormat).not.toHaveProperty('format')
    expect(properties.deniedReference).not.toHaveProperty('referenceEntity')
    expect(properties.deniedReference).not.toHaveProperty('x-ui')
    expect(properties.opaque).not.toHaveProperty('unrecognized')
    expect(properties.safe).not.toHaveProperty('examples')
    for (const key of ['anchored', 'private/value', 'alias', 'alias_target', 'dynamic_target', 'ambiguous_a', 'ambiguous_b']) expect((schema.$defs as any)[key], key).not.toHaveProperty('description')
  }
  for (const schema of [body.model.entities.specimens.writeSchema, body.model.entities.specimens.updateSchema]) {
    expect(schema.properties).toHaveProperty('state')
    expect(JSON.stringify((schema.properties as any).state)).not.toContain(canary)
  }
  expect(JSON.stringify(body)).not.toContain(canary)
  expect(body.model.entities).not.toHaveProperty('vaults')
  const entity = body.model.entities.specimens
  expect(Object.keys(entity.fields)).toEqual(['id', 'name', 'count'])
  expect(entity).not.toHaveProperty('displayField')
  expect(entity.fields.count.ui).not.toHaveProperty('signedBy')
  expect(entity.listColumns).toEqual(['name'])
  expect(entity.list?.views).toEqual([])
  expect(body.model.enumLabels).toEqual({})
  expect(body.model.ui?.navigation?.items).toEqual([])
  expect(body.console === null).toBe(!provider)
  if (provider) {
    expect(body.console?.pages.some(page => page.id === 'private_dependencies')).toBe(false)
    expect(body.console?.entities).not.toHaveProperty('vaults')
    expect(body.console?.entities.specimens.fields).not.toHaveProperty('secret')
    expect(body.console?.entities.specimens.list?.views).toEqual([])
  }
  expect((await app.request('http://localhost/o/org-a/console-model')).status).toBe(401)
  expect((await request('/o/org-b/console-model', 'viewer')).status).toBe(403)
})

it('live provider field masks prune label dependencies and references throughout presentation metadata', async () => {
  const base = fixture()
  const config = defineInstance({
    ...base,
    plugins: [...plugins, {
      name: 'narrow-fields', version: '1',
      fieldMask: () => ['id', 'name', 'summary', 'parent_id', 'occurred_at', 'count'],
    }],
    entities: { specimens: { ...base.entities.specimens, displayField: 'summary', label: 'secret' } },
    ui: { entities: { specimens: {
      views: [{ kind: 'calendar', startField: 'occurred_at', titleField: 'note' }],
      list: { columns: ['name', 'note', 'ancestor'], search: ['name', 'note'],
        relatedColumns: { ancestor: { via: 'parent_id', field: 'parent_id' } },
        sort: { count: { fields: ['count', 'lower'] } }, defaultSort: { key: 'count', direction: 'asc' },
        filter: { name: 'text', note: 'text' },
        views: [{ id: 'nested_private', label: 'Private', where: { parent: { secret: { eq: secret } } } }],
      },
      detail: {
        fields: ['name', 'note'], metrics: [{ field: 'count', unitField: 'state' }],
        lists: { notes: { entity: 'specimens', label: 'Notes', bind: { field: 'parent_id', record: 'id' }, columns: ['name', 'note'], create: true } },
        relations: { parent: { columns: ['name', 'note'], defaultSort: { key: 'note', direction: 'asc' } } },
        sections: [{ row: ['children', 'notes'] }],
      },
    } } },
  })
  await start(config)
  const body = await contract('viewer')
  const entity = body.model.entities.specimens
  // The configured viewer mask and the provider mask intersect; neither is sufficient alone.
  expect(Object.keys(entity.fields)).toEqual(['id', 'name'])
  expect(entity).not.toHaveProperty('displayField')
  expect(entity).not.toHaveProperty('labelDependencies')
  expect(entity.listColumns).toEqual(['name'])
  expect(entity.list).toEqual({ columns: [{ field: 'name' }], relatedColumns: {}, search: ['name'], sort: {}, filter: { name: { kind: 'text', placement: 'panel', operators: ['contains'] } }, views: [] })
  expect(entity.views).toEqual([])
  expect(entity.detail).toEqual({ fields: ['name'], metrics: [], lists: {}, relations: {}, sections: [] })
  expect(entity.relations).toEqual({})
  expect(JSON.stringify(body)).not.toContain(secret)

  // Expand the live role while retaining the provider mask: safe references survive.
  await env.DB.prepare("UPDATE memberships SET role='owner' WHERE user_id='viewer'").run()
  const expanded = (await contract('viewer')).model.entities.specimens
  expect(Object.keys(expanded.fields)).toEqual(['id', 'name', 'count', 'occurred_at', 'parent_id'])
  expect(expanded).not.toHaveProperty('displayField')
  expect(expanded).not.toHaveProperty('labelDependencies')
  expect(expanded.listColumns).toEqual(['name', 'ancestor'])
  expect(expanded.detail?.lists?.notes).toEqual({ entity: 'specimens', label: 'Notes', bind: { field: 'parent_id', record: 'id' }, columns: ['name'], create: true })
  expect(expanded.detail?.relations?.parent).toEqual({ columns: ['name'] })
  expect(expanded.detail?.sections).toEqual([{ row: ['children', 'notes'] }])
  expect(expanded.relations).toHaveProperty('parent')
})

// Exercise both presentation entry points through the serialized console-model boundary.
function detailCardsFixture(source: 'canonical' | 'contribution', detail: ConsoleEntityDisplay['detail'], base = fixture()) {
  const display = { detail }
  return defineInstance({ ...base,
    ui: source === 'canonical' ? { entities: { specimens: display } } : undefined,
    plugins: [...base.plugins!, consoleUI(), ...(source === 'contribution' ? [{
      name: 'detail-cards', version: '1', requires: { console: '^1' as const },
      contributes: { console: { entities: { specimens: display } } },
    }] : [])],
  })
}
const detailCardLists = { notes: { entity: 'specimens', label: 'Notes', bind: { field: 'parent_id', record: 'id' as const }, columns: ['name'] } }
/** Oracle for screens.tsx:107,116-119: use the real adapter, group plan and read query.
 * Only the JSX card-name selection is mirrored; no catalog selection code is reused. */
function rendererRelationCaptionKeys(body: ConsoleModelContract) {
  const { model, capabilities: caps } = adaptConsoleModel(body)
  const keys = new Set<string>()
  for (const [entity, definition] of Object.entries(model.entities)) {
    if (!caps.entities[entity]?.operations.includes('read') || !caps.entities[entity]?.readable.includes('id')) continue
    const plan = detailPlan(model, entity, caps)
    const readable = projection(model, entity, caps).filter(field => !accountLinkField(model, entity, field))
    const separate = (plan?.relations ?? readableRelations(model, entity, caps).filter(([, relation]) => relation.cardinality === '1:n'
      || (separateRelations(model) || definition.detail || Object.values(definition.relations).some(relation => relation.through))
      && !(definition.detail?.fields ?? readable).includes(relation.field)))
      .filter(([name, relation]) => !accountLinkRelation(model, entity, relation) && !definition.detail?.lists?.[name]).map(([name]) => name)
    const included = Object.keys(readQuery(model, entity, caps, { id: 'synthetic-row' }).include ?? {})
      .filter(name => !accountLinkRelation(model, entity, definition.relations[name]))
    for (const name of [...separate, ...included]) for (const key of [`relation_${name}`, `relation_${name}_${entity}`]) keys.add(key)
  }
  return [...keys].sort()
}
function relationCaptionLabels(config: ReturnType<typeof fixture>) {
  // Seed every configured relation (including ones the actor cannot read) and an unreferenced canary.
  const keys = [...new Set(Object.entries(config.entities).flatMap(([entity, definition]) => Object.keys(definition.relations)
    .flatMap(name => [`relation_${name}`, `relation_${name}_${entity}`])).concat('relation_unreferenced', 'relation_unreferenced_specimens'))]
  return Object.fromEntries(['en', 'cs'].map(language => [language, Object.fromEntries(keys.map(key => [key, `${language === 'cs' ? 'Popisek' : 'Caption'}: ${key}`]))]))
}
function expectRendererRelationCaptions(body: ConsoleModelContract, labels: ReturnType<typeof relationCaptionLabels>) {
  expect(body.model.entities).toHaveProperty('specimens')
  const expected = rendererRelationCaptionKeys(body)
  for (const language of ['en', 'cs']) {
    const actual = Object.fromEntries(Object.entries(body.model.enumLabels?.[language] ?? {}).filter(([key]) => key.startsWith('relation_')).sort())
    expect.soft(Object.keys(actual), `${language} renderer caption keys`).toEqual(expected)
    expect.soft(actual, `${language} renderer caption parity`).toEqual(Object.fromEntries(expected.map(key => [key, labels[language][key]])))
  }
}
for (const source of ['canonical', 'contribution'] as const) {
  it.each([
    { name: 'context list row', sections: [{ row: ['info', 'notes'] }], granted: [{ row: ['info', 'notes'] }], revoked: [{ row: ['info'] }] },
    { name: 'relation row', sections: [{ row: ['info', 'children'] }], granted: [{ row: ['info', 'children'] }], revoked: [{ row: ['info'] }] },
    { name: 'three card row', sections: [{ row: ['children', 'info', 'notes'] }], granted: [{ row: ['children', 'info', 'notes'] }], revoked: [{ row: ['info'] }] },
    { name: 'empty pruned row', sections: [{ row: ['children', 'notes'] }, { fields: 'info' as const }], granted: [{ row: ['children', 'notes'] }, { fields: 'info' }], revoked: [{ fields: 'info' }] },
    { name: 'two stacks', sections: [{ stacks: [['info', 'children'], ['notes']] as [string[], string[]], weights: [1.45, 1] as [number, number], stackedOrder: ['notes', 'info', 'children'] }],
      granted: [{ stacks: [['info', 'children'], ['notes']], weights: [1.45, 1], stackedOrder: ['notes', 'info', 'children'] }] as any, revoked: [{ stacks: [['info']], weights: [1.45], stackedOrder: ['info'] }] as any },
    { name: 'two stacks losing one stack', sections: [{ stacks: [['children'], ['info', 'notes']] as [string[], string[]], weights: [0.8, 1.2] as [number, number] }],
      granted: [{ stacks: [['children'], ['info', 'notes']], weights: [0.8, 1.2] }] as any, revoked: [{ stacks: [['info']], weights: [1.2] }] as any },
    { name: 'two stacks keeping only the second stack keeps its weight and prunes order', sections: [{ stacks: [['children', 'notes'], ['info']] as [string[], string[]], weights: [2, 0.5] as [number, number], stackedOrder: ['children', 'info', 'notes'] }],
      granted: [{ stacks: [['children', 'notes'], ['info']], weights: [2, 0.5], stackedOrder: ['children', 'info', 'notes'] }] as any, revoked: [{ stacks: [['info']], weights: [0.5], stackedOrder: ['info'] }] as any },
    { name: 'two stacks with unspecified cards leave them out of sections', sections: [{ stacks: [['info'], ['children']] as [string[], string[]], weights: [1, 1] as [number, number] }],
      granted: [{ stacks: [['info'], ['children']], weights: [1, 1] }] as any, revoked: [{ stacks: [['info']], weights: [1] }] as any },
    { name: 'two stacks interleaved order loses denied cards only', sections: [{ stacks: [['info', 'children'], ['notes']] as [string[], string[]], weights: [1.2, 0.8] as [number, number], stackedOrder: ['info', 'notes', 'children'] }],
      granted: [{ stacks: [['info', 'children'], ['notes']], weights: [1.2, 0.8], stackedOrder: ['info', 'notes', 'children'] }] as any, revoked: [{ stacks: [['info']], weights: [1.2], stackedOrder: ['info'] }] as any },
    { name: 'two stacks all denied', sections: [{ stacks: [['children'], ['notes']] as [string[], string[]], weights: [1, 1] as [number, number] }],
      granted: [{ stacks: [['children'], ['notes']], weights: [1, 1] }] as any, revoked: [] },
    { name: 'unspecified card fallback', sections: [{ row: ['notes'] }], granted: [{ row: ['notes'] }], revoked: [] },
    { name: 'no sections fallback', sections: undefined, granted: undefined, revoked: undefined },
  ])(`C4 ${source}: $name preserves declared cards across live revocation`, async ({ sections, granted, revoked }) => {
    await start(detailCardsFixture(source, { fields: ['name'], lists: detailCardLists, relations: { children: { columns: ['name'] } }, sections: sections as any }))
    const check = (body: ConsoleModelContract, expected: typeof granted, allowed: boolean) => {
      const displays = [body.console!.entities.specimens,
        ...(source === 'canonical' ? [body.model.entities.specimens, body.model.ui!.entities!.specimens, body.console!.modelUi!.entities!.specimens] : [])]
      for (const display of displays) {
        expect(display.detail?.sections).toEqual(expected)
        expect(Object.keys(display.detail!.lists!)).toEqual(allowed ? ['notes'] : [])
        expect(Object.keys(display.detail!.relations!)).toEqual(allowed ? ['children'] : [])
      }
      expect(Object.keys(body.model.entities.specimens.relations)).toEqual(allowed ? ['parent', 'children'] : [])
    }
    check(await contract(), granted, true)
    // Same user and endpoint, different live field grants: parent_id is revoked.
    await env.DB.prepare("UPDATE memberships SET role='viewer' WHERE user_id='owner'").run()
    check(await contract(), revoked, false)
  })

it(`C9 ${source}: detail list labels and relation captions enter the dictionary only with projected cards`, async () => {
  const base = detailCardsFixture(source, { fields: ['name'], lists: { notes: { ...detailCardLists.notes, label: 'c9_roster' } }, relations: { children: { columns: ['name'] } } })
  const labels = { en: { c9_roster: 'Roster', relation_children: 'Kids', relation_children_specimens: 'Kids ctx', c9_unreferenced: 'Nope' },
    cs: { c9_roster: 'Soupiska', relation_children: 'Děti', relation_children_specimens: 'Děti ctx', c9_unreferenced: 'Ne' } }
  await start(defineInstance({ ...base, enumLabels: labels }))
  const owner = await contract()
  for (const language of ['en', 'cs'] as const) {
    expect(owner.model.enumLabels?.[language]).toMatchObject({ c9_roster: labels[language].c9_roster, relation_children: labels[language].relation_children, relation_children_specimens: labels[language].relation_children_specimens })
    expect(owner.model.enumLabels?.[language]).not.toHaveProperty('c9_unreferenced')
  }
  // Revoked parent_id removes the projected cards and their captions.
  await env.DB.prepare("UPDATE memberships SET role='viewer' WHERE user_id='owner'").run()
  const viewer = await contract()
  expect(JSON.stringify(viewer.model.enumLabels ?? {})).not.toContain('c9_roster')
  expect(JSON.stringify(viewer.model.enumLabels ?? {})).not.toContain('relation_children')
})

it(`C9 ${source}: default 1:n relation cards without detail.relations hints keep captions`, async () => {
  const base = detailCardsFixture(source, { fields: ['name'] })
  const labels = { en: { relation_children: 'Kids', relation_children_specimens: 'Kids ctx' }, cs: { relation_children: 'Děti', relation_children_specimens: 'Děti ctx' } }
  await start(defineInstance({ ...base, enumLabels: labels }))
  for (const language of ['en', 'cs'] as const) expect((await contract()).model.enumLabels?.[language]).toMatchObject(labels[language])
})

it(`C9 ${source}: an uncaptioned relation card takes its field or entity caption, an explicit caption wins`, async () => {
  const base = detailCardsFixture(source, { fields: ['name'] })
  const cs = { field_parent_id_specimens: 'Nadřazený vzorek', entity_specimens: 'Vzorky' }
  await start(defineInstance({ ...base, enumLabels: { cs } }))
  expect((await contract()).model.enumLabels?.cs).toMatchObject({ relation_parent_specimens: 'Nadřazený vzorek', relation_children_specimens: 'Vzorky' })
  await reset()
  await start(defineInstance({ ...base, enumLabels: { cs: { ...cs, relation_children: 'Děti' } } }))
  const explicit = (await contract()).model.enumLabels?.cs
  expect(explicit).toMatchObject({ relation_children: 'Děti' })
  expect(explicit).not.toHaveProperty('relation_children_specimens')
})

it(`C9 ${source}: relation cards that share a target entity get distinct captions`, async () => {
  const base = detailCardsFixture(source, { fields: ['name'] })
  const specimens = base.entities.specimens
  const config = (cs: Record<string, string>) => defineInstance({ ...base, enumLabels: { cs }, entities: { ...base.entities, specimens: { ...specimens,
    fields: { ...specimens.fields, mentor_id: { type: 'ref', entity: 'specimens' } },
    relations: { ...specimens.relations, mentees: { entity: 'specimens', field: 'mentor_id', many: true } },
  } } })
  const cs = { entity_specimens: 'Vzorky', field_parent_id_specimens: 'Nadřazený', field_mentor_id_specimens: 'Mentor' }
  await start(config(cs))
  expect((await contract()).model.enumLabels?.cs).toMatchObject({ relation_children_specimens: 'Vzorky (Nadřazený)', relation_mentees_specimens: 'Vzorky (Mentor)' })
  // No caption for one reference field: that card keeps its key-based name instead of a shared heading.
  await reset()
  const { field_mentor_id_specimens: _, ...partial } = cs
  await start(config(partial))
  const labels = (await contract()).model.enumLabels?.cs
  expect(labels).toMatchObject({ relation_children_specimens: 'Vzorky (Nadřazený)' })
  expect(labels).not.toHaveProperty('relation_mentees_specimens')
})

it.each([
  { name: 'no detail: to-one include card and 1:n card', detail: undefined },
  { name: 'detail without groups: separate to-one card', detail: { fields: ['name'] } },
  { name: 'detail shows the FK field inline', detail: { fields: ['name', 'parent_id'] } },
  { name: 'groups: only hinted relations', detail: { groups: [{ id: 'main', label: 'Main', fields: ['name'] }], relations: { parent: { columns: ['name'] } } } },
  { name: 'groups without hints', detail: { groups: [{ id: 'main', label: 'Main', fields: ['name'] }] } },
  { name: 'relation shadowed by a list', detail: { fields: ['name'], lists: { children: { ...detailCardLists.notes, label: 'c9_children' } } } },
] as const)(`C9 ${source}: relation caption parity $name`, async ({ detail }) => {
  const base = detailCardsFixture(source, detail as ConsoleEntityDisplay['detail'])
  const labels = relationCaptionLabels(base)
  await start(defineInstance({ ...base, enumLabels: labels }))
  expectRendererRelationCaptions(await contract(), labels)
  await env.DB.prepare("UPDATE memberships SET role='viewer' WHERE user_id='owner'").run()
  expectRendererRelationCaptions(await contract(), labels)
})

  it.each([
    { name: 'duplicate info in row', detail: { sections: [{ row: ['info', 'info'] }] }, error: /Duplicate UI detail layout card/ },
    { name: 'duplicate info across sections', detail: { sections: [{ fields: 'info' as const }, { row: ['info'] }] }, error: /Duplicate UI detail layout card/ },
    { name: 'duplicate list', detail: { lists: detailCardLists, sections: [{ row: ['notes'] }, { row: ['notes'] }] }, error: /Duplicate UI detail layout card/ },
    { name: 'unknown card', detail: { sections: [{ row: ['unknown'] }] }, error: /Unknown UI detail layout card/ },
    { name: 'to-one relation', detail: { sections: [{ row: ['parent'] }] }, error: /Unknown UI detail layout card/ },
    { name: 'empty row', detail: { sections: [{ row: [] }] }, error: /Too small/ },
    { name: 'reserved list key', detail: { lists: { info: detailCardLists.notes } }, error: /Invalid UI context list/ },
  ])(`C4 ${source}: rejects $name before projection`, ({ detail, error }) => {
    expect(() => new KernelRegistry(detailCardsFixture(source, detail))).toThrow(error)
  })
}

type CaptionParityTrait = 'separate' | 'through' | 'denied-target' | 'denied-fk' | 'account-link' | 'relation-limit' | 'registry-without-detail' | 'no-provider'
interface CaptionParityCase { name: string; canonical?: ConsoleEntityDisplay['detail']; contribution?: ConsoleEntityDisplay['detail']; trait?: CaptionParityTrait }
const captionGroups = [{ id: 'main', label: 'Main', fields: ['name'] }]
const captionParityCases: CaptionParityCase[] = [
  { name: 'P2 counterexample: contribution fields omit canonical FK', canonical: { fields: ['name', 'parent_id'] }, contribution: { fields: ['name'] } },
  { name: 'contribution fields add canonical omitted FK', canonical: { fields: ['name'] }, contribution: { fields: ['name', 'parent_id'] } },
  { name: 'contribution groups replace canonical fields', canonical: { fields: ['name'] }, contribution: { groups: captionGroups, relations: { parent: { columns: ['name'] } } } },
  { name: 'contribution fields replace canonical groups', canonical: { groups: captionGroups, relations: { children: { columns: ['name'] } } }, contribution: { fields: ['name'] } },
  { name: 'contribution groups select children instead of parent', canonical: { groups: captionGroups, relations: { parent: { columns: ['name'] } } }, contribution: { groups: captionGroups, relations: { children: { columns: ['name'] } } } },
  { name: 'contribution groups select parent instead of children', canonical: { groups: captionGroups, relations: { children: { columns: ['name'] } } }, contribution: { groups: captionGroups, relations: { parent: { columns: ['name'] } } } },
  { name: 'contribution removes canonical list shadow', canonical: { fields: ['name'], lists: { children: detailCardLists.notes } }, contribution: { fields: ['name'] } },
  { name: 'contribution adds list shadow', canonical: { fields: ['name'] }, contribution: { fields: ['name'], lists: { children: detailCardLists.notes } } },
  { name: 'empty contribution detail clears all canonical detail hints', canonical: { groups: captionGroups, relations: { parent: { columns: ['name'] } }, lists: { children: detailCardLists.notes } }, contribution: {} },
  { name: 'registry entity without detail retains canonical detail', canonical: { fields: ['name'] }, trait: 'registry-without-detail' },
  { name: 'no registry retains canonical detail', canonical: { fields: ['name'] }, trait: 'no-provider' },
  { name: 'separateRelations above exists limit without detail', trait: 'separate' },
  { name: 'separateRelations above exists limit with separate to-one card', canonical: { fields: ['name'] }, trait: 'separate' },
  { name: 'through relation disables include cards without detail', trait: 'through' },
  { name: 'denied target removes cards and captions', canonical: { fields: ['name'] }, trait: 'denied-target' },
  { name: 'denied FK removes cards and captions', canonical: { fields: ['name'] }, trait: 'denied-fk' },
  { name: 'account link excluded from include cards', trait: 'account-link' },
  { name: 'account link excluded from separate cards', canonical: { fields: ['name'] }, trait: 'account-link' },
  { name: 'to-one cards beyond relations limit stay out', trait: 'relation-limit' },
]
function captionParityFixture({ canonical, contribution, trait }: CaptionParityCase) {
  const base = fixture()
  const provider = consoleUI()
  const input: InstanceInput = { ...base,
    ui: { entities: { specimens: { ...(canonical !== undefined ? { detail: canonical } : {}) } } },
    plugins: [...plugins, ...(trait === 'no-provider' ? [] : [{ ...provider,
      ...(trait === 'registry-without-detail' ? { consoleRegistry(config: InstanceConfig, scope: Scope) {
        const registry = provider.consoleRegistry!(config, scope)
        const { detail, ...overlay } = registry.entities.specimens
        return { ...registry, entities: { ...registry.entities, specimens: { ...overlay, lookup: true } } }
      } } : {}),
    }]), ...(contribution !== undefined ? [{ name: 'caption-parity', version: '1', requires: { console: '^1' as const },
      contributes: { console: { entities: { specimens: { detail: contribution } } } },
    }] : [])],
  }
  const entities = input.entities!
  const specimens = entities.specimens
  if (trait === 'separate') for (let index = 0; index < QUERY_LIMITS.exists; index++) specimens.fields[`extra_ref_${index}`] = { type: 'ref', entity: 'specimens' }
  if (trait === 'denied-fk') input.policies = { ...base.policies, specimens: { ...base.policies.specimens, owner: { where: {}, fields: ['name'] } } }
  if (trait === 'denied-target' || trait === 'relation-limit') {
    entities.targets = { fields: { name: { type: 'string' } } }
    input.policies = { ...base.policies, targets: { owner: 'all' } }
    input.permissions = { ...base.permissions, owner: { specimens: ['read'], targets: trait === 'denied-target' ? [] : ['read'] } }
    specimens.fields.target_id = { type: 'ref', entity: 'targets' }
    specimens.relations = trait === 'denied-target' ? { target: { entity: 'targets', field: 'target_id' } }
      : Object.fromEntries(Array.from({ length: QUERY_LIMITS.relations + 1 }, (_, index) => [`target_${index}`, { entity: 'targets', field: 'target_id' }]))
    if (trait === 'relation-limit') delete specimens.fields.parent_id
  }
  if (trait === 'through') {
    const commands = { createCommand: 'joins/create', deleteCommand: 'joins/delete' }
    input.commands = Object.values(commands)
    entities.joins = { displayField: 'id', fields: { specimen_id: { type: 'ref', entity: 'specimens' }, target_id: { type: 'ref', entity: 'targets' } } }
    entities.targets = { fields: { name: { type: 'string' } }, relations: { specimens: { entity: 'joins', field: 'target_id', many: true, through: { entity: 'specimens', field: 'specimen_id', ...commands } } } }
    specimens.relations = { ...specimens.relations, targets: { entity: 'joins', field: 'specimen_id', many: true, through: { entity: 'targets', field: 'target_id', ...commands } } }
    input.permissions = { ...base.permissions, owner: { specimens: ['read'], joins: ['read'], targets: ['read'] } }
    input.policies = { ...base.policies, joins: { owner: 'all' }, targets: { owner: 'all' } }
  }
  if (trait === 'account-link') {
    input.account = { entity: 'users' }
    entities.users = { fields: { name: { type: 'string' } } }
    specimens.fields.user = { type: 'ref', entity: 'users', userLink: true }
    specimens.relations = { ...specimens.relations, account: { entity: 'users', field: 'user' } }
    input.permissions = { ...base.permissions, owner: { specimens: ['read'], users: ['read'] } }
    input.policies = { ...base.policies, users: { owner: 'all' } }
  }
  return defineInstance(input)
}
it.each(captionParityCases)('C9 renderer matrix: $name', async row => {
  const base = captionParityFixture(row)
  const labels = relationCaptionLabels(base)
  const scope: Scope = { organizationId: 'org-a', role: 'owner', actor: { type: 'user', id: 'owner' }, correlationId: 'caption-parity' }
  // Direct projection calls need the credential provenance normally set by requireScope.
  scopeOperations.set(scope, { operations: null })
  // Account fixtures also need a verified membership/account projection for policy evaluation.
  await loadActorProjection(base, scope, async <T>() => ({ id: 'owner', name: 'Owner', user_id: 'owner', organization_id: 'org-a', role: 'owner' }) as T)
  const body = consoleModel(new KernelRegistry(defineInstance({ ...base, enumLabels: labels })), scope)
  const { model, capabilities: caps } = adaptConsoleModel(body)
  // Guard the intended branch so a fixture cannot silently stop exercising its boundary.
  expect(caps.entities.specimens.operations).toContain('read')
  expect(model.entities).toHaveProperty('specimens')
  const definition = model.entities.specimens
  if (row.trait === 'separate') {
    expect(Object.values(definition.fields).filter(field => field.type === 'ref').length).toBeGreaterThan(QUERY_LIMITS.exists)
    expect(separateRelations(model)).toBe(true)
    expect(Object.keys(readQuery(model, 'specimens', caps, { id: 'synthetic-row' }).include ?? {})).toHaveLength(0)
  }
  if (row.trait === 'through') {
    expect(readableRelations(model, 'specimens', caps).some(([, relation]) => relation.through)).toBe(true)
    expect(separateRelations(model)).toBe(false)
    expect(definition.detail).toBeUndefined()
    expect(Object.keys(readQuery(model, 'specimens', caps, { id: 'synthetic-row' }).include ?? {})).toHaveLength(0)
  }
  if (row.trait === 'denied-target') {
    expect(caps.entities.targets.operations).not.toContain('read')
    expect(definition.relations).toEqual({})
  }
  if (row.trait === 'denied-fk') {
    expect(caps.entities.specimens.readable).not.toContain('parent_id')
    expect(definition.relations).toEqual({})
  }
  if (row.trait === 'account-link') expect(readableRelations(model, 'specimens', caps).some(([, relation]) => accountLinkRelation(model, 'specimens', relation))).toBe(true)
  if (row.trait === 'relation-limit') {
    expect(Object.keys(definition.relations).length).toBeGreaterThan(model.limits.relations)
    expect(separateRelations(model)).toBe(false)
    expect(Object.keys(readQuery(model, 'specimens', caps, { id: 'synthetic-row' }).include ?? {})).toHaveLength(model.limits.relations)
  }
  if (row.trait === 'registry-without-detail') expect(body.console!.entities.specimens).not.toHaveProperty('detail')
  if (row.trait === 'no-provider') expect(body.console).toBeNull()
  expect(definition.detail).toEqual(row.contribution !== undefined ? body.console!.entities.specimens.detail : body.model.entities.specimens.detail)
  expectRendererRelationCaptions(body, labels)
})

const permissionStacks: ConsoleTwoStackSection = {
  stacks: [['children', 'tags'], ['info', 'notes']], weights: [1.45, 0.65], stackedOrder: ['children', 'info', 'tags', 'notes'],
}
const childPermissionStacks: ConsoleTwoStackSection = {
  stacks: [['children'], ['info', 'tags', 'notes']], weights: [1.45, 0.65], stackedOrder: ['info', 'children', 'tags', 'notes'],
}
const throughPermissionStacks: ConsoleTwoStackSection = {
  stacks: [['tags'], ['info', 'children', 'notes']], weights: [1.45, 0.65], stackedOrder: ['info', 'tags', 'children', 'notes'],
}
const listPermissionStacks: ConsoleTwoStackSection = {
  stacks: [['notes'], ['children', 'info', 'tags']], weights: [1.45, 0.65], stackedOrder: ['children', 'notes', 'info', 'tags'],
}
const detailPermissionCases = [
  { name: 'information field', entity: 'specimens', field: 'note', card: undefined, section: permissionStacks, expected: permissionStacks, order: ['children', 'info', 'tags', 'notes'] },
  { name: 'conditional operand', entity: 'specimens', field: 'enabled', card: undefined, section: permissionStacks, expected: permissionStacks, order: ['children', 'info', 'tags', 'notes'] },
  { name: 'relation target read', entity: 'child_records', field: undefined, card: 'children', section: childPermissionStacks,
    expected: { stacks: [['info', 'tags', 'notes']], weights: [0.65], stackedOrder: ['info', 'tags', 'notes'] }, order: ['info', 'tags', 'notes'] },
  { name: 'relation target id only, bind kept', entity: 'child_records', field: 'id', card: 'children', section: childPermissionStacks,
    expected: { stacks: [['info', 'tags', 'notes']], weights: [0.65], stackedOrder: ['info', 'tags', 'notes'] }, order: ['info', 'tags', 'notes'] },
  { name: 'relation bind field', entity: 'child_records', field: 'specimen_id', card: 'children', section: childPermissionStacks,
    expected: { stacks: [['info', 'tags', 'notes']], weights: [0.65], stackedOrder: ['info', 'tags', 'notes'] }, order: ['info', 'tags', 'notes'] },
  { name: 'relation through field only', entity: 'specimen_labels', field: 'label_id', card: 'tags', section: throughPermissionStacks,
    expected: { stacks: [['info', 'children', 'notes']], weights: [0.65], stackedOrder: ['info', 'children', 'notes'] }, order: ['info', 'children', 'notes'] },
  { name: 'application access', entity: undefined, field: undefined, card: '_row_access', section: permissionStacks, expected: permissionStacks, order: ['children', 'info', 'tags', 'notes'] },
  { name: 'list bind field', entity: 'note_records', field: 'specimen_id', card: 'notes', section: listPermissionStacks,
    expected: { stacks: [['children', 'info', 'tags']], weights: [0.65], stackedOrder: ['children', 'info', 'tags'] }, order: ['children', 'info', 'tags'] },
]
for (const source of ['canonical', 'contribution'] as const) {
  it.each(detailPermissionCases)(`C4 ${source}: two-stack projection independently denies $name`, async testCase => {
    let denied = false
    const conditional = testCase.name === 'conditional operand'
    const detail: NonNullable<ConsoleEntityDisplay['detail']> = {
      ...(conditional ? { summary: [], groups: [{ id: 'conditional', label: 'Conditional', fields: [{ field: 'note', when: { field: 'enabled', eq: true } }] }] } : { fields: ['note'] }),
      lists: {
        notes: { entity: 'note_records', label: 'Notes', bind: { field: 'specimen_id', record: 'id' }, columns: ['name'] },
        append_a: detailCardLists.notes, append_b: detailCardLists.notes,
      },
      relations: { children: { columns: ['name'] }, tags: { columns: ['label_id'] } }, sections: [testCase.section],
    }
    const base = fixture()
    const config = detailCardsFixture(source, detail, defineInstance({ ...base, account: { entity: 'users' }, commands: ['labels/add', 'labels/remove'],
      entities: {
        specimens: { ...base.entities.specimens,
          fields: { ...base.entities.specimens.fields, user: { type: 'ref', entity: 'users', userLink: true, readOnly: true } },
          relations: {
            user_account: { entity: 'users', field: 'user' },
            children: { entity: 'child_records', field: 'specimen_id', many: true },
            tags: { entity: 'specimen_labels', field: 'specimen_id', many: true,
              through: { entity: 'labels', field: 'label_id', createCommand: 'labels/add', deleteCommand: 'labels/remove' } },
          },
        },
        users: { fields: { name: { type: 'string' } } },
        child_records: { fields: { name: { type: 'string' }, specimen_id: { type: 'ref', entity: 'specimens' } } },
        note_records: { fields: { name: { type: 'string' }, specimen_id: { type: 'ref', entity: 'specimens' } } },
        specimen_labels: { displayField: 'id', fields: { specimen_id: { type: 'ref', entity: 'specimens' }, label_id: { type: 'ref', entity: 'labels' } } },
        labels: { fields: { name: { type: 'string' } }, relations: {
          specimens: { entity: 'specimen_labels', field: 'label_id', many: true,
            through: { entity: 'specimens', field: 'specimen_id', createCommand: 'labels/add', deleteCommand: 'labels/remove' } },
        } },
      },
      permissions: { ...base.permissions, owner: { ...base.permissions.owner, users: ['read'], child_records: ['read'], note_records: ['read'], specimen_labels: ['read'], labels: ['read'] } },
      policies: { ...base.policies, users: { owner: 'all' }, child_records: { owner: 'all' }, note_records: { owner: 'all' }, specimen_labels: { owner: 'all' }, labels: { owner: 'all' } },
      plugins: [...base.plugins!, members, {
        name: 'detail-permission-matrix', version: '1',
        fieldMask(entity) { return fieldsFor(this.config, entity).filter(field => !(denied && entity === testCase.entity && field === testCase.field)) },
        commandGuard(command) {
          const blocked = denied && (testCase.name === 'application access'
            ? 'system' in command.permission && command.permission.system === 'invitations.read'
            : testCase.name === 'relation target read' && 'entity' in command.permission && command.permission.entity === testCase.entity && command.permission.operation === 'read')
          return blocked ? { allow: false, code: 'permission_denied' } : { allow: true }
        },
      }],
    }))
    const kernel = new KernelRegistry(config)
    const project = async (): Promise<ConsoleModelContract> => {
      const current: Scope = { organizationId: 'org-a', role: 'owner', actor: { type: 'user', id: 'owner' }, correlationId: 'detail-permission-matrix' }
      scopeOperations.set(current, { operations: null })
      await loadActorProjection(kernel.config, current, async <T>() => ({ id: 'owner', user_id: 'owner', name: 'Owner', role: 'owner', organization_id: 'org-a' }) as T)
      return JSON.parse(JSON.stringify(consoleModel(kernel, current)))
    }
    const check = (body: ConsoleModelContract, revoked: boolean) => {
      const displays = [body.console!.entities.specimens,
        ...(source === 'canonical' ? [body.model.entities.specimens, body.model.ui!.entities!.specimens, body.console!.modelUi!.entities!.specimens] : [])]
      const relations = revoked && testCase.card === 'children' ? ['tags'] : revoked && testCase.card === 'tags' ? ['children'] : ['children', 'tags']
      const lists = revoked && testCase.card === 'notes' ? ['append_a', 'append_b'] : ['notes', 'append_a', 'append_b']
      expect(Object.keys(body.model.entities.specimens.relations)).toEqual(['user_account', ...relations])
      expect(body.model.entities.specimens.accountLink).toEqual({ field: 'user', entity: 'users' })
      expect(body.model.entities.specimens.rowAccess).toBe(!(revoked && testCase.card === '_row_access'))
      for (const display of displays) {
        expect(display.detail?.sections).toEqual([revoked ? testCase.expected : testCase.section])
        expect(Object.keys(display.detail!.relations!)).toEqual(relations)
        expect(Object.keys(display.detail!.lists!)).toEqual(lists)
        if (conditional) {
          expect(display.detail?.groups).toEqual(revoked ? [] : detail.groups)
          // Only the condition operand is denied; the displayed value remains readable.
          expect(body.model.entities.specimens.fields).toHaveProperty('note')
        } else expect(display.detail?.fields).toEqual(revoked && testCase.name === 'information field' ? [] : ['note'])
        // Use the real, pure layout planner: no browser or synthetic reimplementation.
        // Authorized collections have no rows here and still remain available cards.
        const available = ['info', ...(body.model.entities.specimens.rowAccess ? ['_row_access'] : []), ...relations, ...lists]
        const plan = planDetailLayout(display.detail!.sections!, available)
        const flattened = plan.flatMap(item => item.kind === 'stacks' ? item.order : item.keys)
        const appended = [...(body.model.entities.specimens.rowAccess ? ['_row_access'] : []), 'append_a', 'append_b']
        expect(flattened).toEqual([...(revoked ? testCase.order : testCase.section.stackedOrder!), ...appended])
        expect(flattened).toHaveLength(available.length)
        expect(new Set(flattened).size).toBe(available.length)
        expect([...flattened].sort()).toEqual([...available].sort())
        expect(plan.slice(1)).toEqual(appended.map(key => ({ kind: 'row', keys: [key] })))
        expect(plan[0]).toMatchObject({ kind: 'stacks', stacks: (revoked && ['children', 'tags', 'notes'].includes(testCase.card ?? '') ? [0.65] : [1.45, 0.65]).map(weight => ({ weight })) })
      }
    }
    const granted = await project()
    check(granted, false)
    denied = true
    const revoked = await project()
    // Prove the other masks and resource grants did not change alongside this input.
    for (const [entity, caps] of Object.entries(granted.capabilities.entities)) {
      expect(revoked.capabilities.entities[entity].readable).toEqual(entity === testCase.entity && testCase.field ? caps.readable.filter(field => field !== testCase.field) : caps.readable)
      expect(revoked.capabilities.entities[entity].operations).toEqual(entity === testCase.entity && ['relation target read', 'relation target id only, bind kept'].includes(testCase.name) ? caps.operations.filter(operation => operation !== 'read') : caps.operations)
    }
    expect(revoked.capabilities.resources).toEqual({ ...granted.capabilities.resources, ...(testCase.card === '_row_access' ? { 'invitations.read': false } : {}) })
    check(revoked, true)
    denied = false
    expect(await project()).toEqual(granted)
  })
}

it.each(['create', 'update'] as const)('%s input metadata requires its own operation and writable field grants', async operation => {
  const base = fixture()
  await start(defineInstance({ ...base, permissions: { ...base.permissions, owner: { specimens: [operation] } } }))
  const entity = (await contract()).model.entities.specimens
  expect(entity.fields).toEqual({})
  expect(entity.columns).toEqual([])
  const allowed = operation === 'create' ? entity.writeSchema : entity.updateSchema
  const denied = operation === 'create' ? entity.updateSchema : entity.writeSchema
  expect(allowed.properties).toHaveProperty('name')
  expect(allowed.properties).not.toHaveProperty('summary')
  expect(allowed.required ?? []).toEqual(operation === 'create' ? ['name'] : [])
  expect(denied.properties).toEqual({})
  expect(denied.required ?? []).toEqual([])
  expect(JSON.stringify(entity)).not.toContain(secret)
})

it('core sanitizes raw provider pages, widget predicates and role/grant navigation before returning the registry', async () => {
  const canary = 'W27_RAW_PROVIDER_PRIVATE_92853'
  const provider = consoleUI()
  await start(defineInstance({ ...fixture(), plugins: [...plugins, {
    ...provider,
    consoleRegistry(config, scope) {
      const registry = provider.consoleRegistry!(config, scope)
      return { ...registry,
        entities: { ...registry.entities, specimens: { ...registry.entities.specimens, unknownAnnotation: canary,
          fields: { ...registry.entities.specimens.fields, name: { unknownAnnotation: canary, kind: 'input' as const } },
          detail: { fields: ['name'], unknownAnnotation: canary },
        } },
        modelUi: { ...registry.modelUi, unknownAnnotation: canary },
        pages: [...registry.pages,
          { id: 'private_widgets', path: '/private', label: canary, widgets: [
            { id: 'private_filter', kind: 'table', label: canary, columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1, where: { secret: { eq: canary } } } },
            { id: 'private_sum', kind: 'stat', label: canary, query: { entity: 'specimens' }, aggregate: { fn: 'sum', field: 'count' } },
          ] },
          { id: 'denied_page', path: '/denied', label: canary, renderer: 'private', grant: 'organizations.update' },
          { id: 'raw_label_dependencies', path: '/raw-labels', label: 'Raw labels', widgets: [
            { id: 'raw_label_where', kind: 'table', label: 'Raw label filter', columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1, labelWhere: { parent_id: { contains: canary } } } },
            { id: 'raw_label_search', kind: 'table', label: 'Raw search', columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1, search: { text: canary, fields: ['parent_id'] } } },
            { id: 'raw_label_order', kind: 'table', label: canary, columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1, orderBy: [{ field: 'parent_id', dir: 'asc', label: true }] } },
          ] },
          { id: 'safe_widgets', path: '/safe', label: 'Safe page', grant: { entity: 'specimens', unknownAnnotation: canary }, unknownAnnotation: canary, widgets: [
            { id: 'safe_list', kind: 'list', label: 'Names', unknownAnnotation: canary, field: 'name', query: { entity: 'specimens', select: ['id', 'name'], limit: 1, where: { state: { eq: 'new' } } } },
          ], sections: [{ row: ['safe_list'] }] },
        ],
        navigation: [...registry.navigation,
          { id: 'private_nav', placement: 'sidebar', label: canary, page: 'private_widgets' },
          { id: 'owner_nav', placement: 'sidebar', label: canary, page: 'core.overview', roles: ['owner'] },
          { id: 'grant_nav', placement: 'sidebar', label: canary, page: 'core.overview', grant: 'organizations.update' },
        ],
      }
    },
  }] }))
  const body = await contract('viewer')
  expect(JSON.stringify(body)).not.toContain(canary)
  expect(body.console?.pages.some(page => page.id === 'private_widgets' || page.id === 'denied_page' || page.id === 'raw_label_dependencies')).toBe(false)
  expect(body.console?.pages.find(page => page.id === 'safe_widgets')).toMatchObject({ widgets: [{ id: 'safe_list' }], sections: [{ row: ['safe_list'] }] })
})

it('commandsOnly entities advertise no CRUD mutations even for an owner', async () => {
  const config = fixture()
  await start(defineInstance({ ...config, entities: { specimens: { ...config.entities.specimens, commandsOnly: true } } }))
  const body = await contract()
  expect(body.model.entities.specimens.commandsOnly).toBe(true)
  expect(body.capabilities.entities.specimens.operations).toEqual(['read'])
  expect((await request('/api/specimens', 'owner', 'POST', { name: 'Forbidden CRUD' })).status).toBe(405)
})

it.each([false, true])('shared schema reachability is cycle-safe and linear with sensitive leaf=%s', async sensitive => {
  const defs: Record<string, unknown> = { leaf: { type: 'string', sensitive, default: secret } }
  for (let level = 99; level >= 0; level--) {
    const target = level === 99 ? 'leaf' : `level_${level + 1}`
    defs[`level_${level}`] = { type: 'object', properties: { left: { $ref: `#/$defs/${target}` }, right: { $ref: `#/$defs/${target}` } } }
  }
  // A back edge checks that shared graph traversal terminates without caching a false result in a cycle.
  defs.cycle = { anyOf: [{ $ref: '#/$defs/cycle' }, { $ref: '#/$defs/level_0' }], default: secret }
  const input = z.object({}).meta({ properties: { graph: { $ref: '#/$defs/cycle', default: secret } }, $defs: defs })
  const kernel = new KernelRegistry(defineInstance({ ...fixture(), commands: [command.name] }), { commands: new Map([[command.name, { ...command, input }]]) })
  const started = performance.now()
  const body = consoleModel(kernel, { organizationId: 'org-a', actor: { type: 'user', id: 'owner' }, role: 'owner', correlationId: 'perf' })
  // Workers update their wall clock on I/O; sample after a timer so synchronous
  // exponential work cannot pass with a frozen performance.now().
  await new Promise(resolve => setTimeout(resolve, 0))
  const elapsed = performance.now() - started
  expect(elapsed).toBeLessThan(200)
  if (sensitive) expect(JSON.stringify(body)).not.toContain(secret)
  else expect((body.model.commands[0].inputSchema.properties as any).graph.default).toBe(secret)
})

it.each([false, true])('readable sensitive presentation literals fail closed for owners and field-authorized viewers, provider=%s', async provider => {
  const canary = 'W27_READABLE_SENSITIVE_PRESENTATION_38917'
  const base = fixture()
  const unsafeWhere = [
    { state: { eq: canary } },
    { and: [{ name: { eq: 'public' } }, { state: { in: [canary] } }] },
    { or: [{ name: { eq: 'public' } }, { not: { state: { eq: canary } } }] },
    { parent: { state: { eq: canary } } },
    { children: { some: { state: { eq: canary } } } },
    { children: { none: { state: { eq: canary } } } },
  ]
  const display: ConsoleEntityDisplay = {
    list: { search: ['name', 'secret'], filter: { state: { kind: 'enum', placement: 'panel', operators: ['in'] }, name: { kind: 'text', placement: 'panel', operators: ['contains'] } },
      sort: { state: { fields: ['state'] }, name: { fields: ['name', 'state'] }, count: { fields: ['count'] } },
      defaultSort: { key: 'state', direction: 'asc' }, views: [
      ...unsafeWhere.map((where, index) => ({ id: `private_${index}`, label: 'Private view', where })),
      { id: 'public', label: 'Public view', where: { name: { eq: 'public' } } },
    ] },
    detail: { relations: { children: { columns: ['name'], defaultSort: { key: 'state', direction: 'asc' } } },
      summary: [{ field: 'name', when: { field: 'state', eq: canary } }], groups: [
      { id: 'private', label: 'Private group', fields: [{ field: 'count', when: { field: 'state', eq: canary } }] },
      { id: 'public', label: 'Public group', fields: [{ field: 'ratio', when: { field: 'enabled', eq: false } }] },
    ] },
  }
  const dependencies: Partial<ConsoleQuery>[] = [
    ...unsafeWhere.map(where => ({ where })),
    { search: { text: canary, fields: ['name', 'state'] } },
    { search: { text: canary, fields: ['parent_id'] } },
    { labelWhere: { parent_id: { contains: canary } } },
    { orderBy: [{ field: 'state', dir: 'asc' }] },
    { orderBy: [{ field: 'parent_id', dir: 'asc', label: true }] },
    { labels: ['parent_id'] },
  ]
  await start(defineInstance({ ...base,
    plugins: [...plugins, ...(provider ? [consoleUI(), {
      name: 'sensitive-presentation', version: '1', requires: { console: '^1' as const },
      contributes: { console: {
        entities: { specimens: { ...display, fields: { count: { signedBy: { field: 'state', negativeValue: canary } } } } },
        pages: [{ id: 'sensitive_widgets', path: '/sensitive-widgets', label: 'Widgets', widgets: [
          ...dependencies.map((dependency, index) => ({ id: `private_${index}`, label: 'Private widget', kind: 'table' as const,
            columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1, ...dependency } })),
          { id: 'public', label: 'Public widget', kind: 'table' as const, columns: ['name'],
            query: { entity: 'specimens', select: ['id', 'name'], limit: 1, search: { text: 'public', fields: ['name'] }, orderBy: [{ field: 'name', dir: 'asc' as const }] } },
        ] }],
      } },
    }] : [])],
    entities: { specimens: { ...base.entities.specimens, displayField: 'state', fields: { ...base.entities.specimens.fields,
      state: { type: 'enum', sensitive: true, required: true, values: [canary], default: canary },
      count: { type: 'int', ui: { signedBy: { field: 'state', negativeValue: canary } } },
      ratio: { type: 'float', ui: { signedBy: { field: 'name', negativeValue: 'public' } } },
    } } },
    permissions: { owner: { specimens: ['read', 'create', 'update'] }, viewer: { specimens: ['read', 'create', 'update'] } },
    policies: { specimens: { owner: 'all', viewer: { where: {}, fields: ['name', 'state', 'count', 'ratio', 'enabled', 'parent_id', 'secret'] } } },
    ui: { entities: { specimens: display } },
  }))
  for (const role of ['owner', 'viewer']) {
    const body = await contract(role)
    expect(body.capabilities.entities.specimens.readable).toContain('state')
    expect(body.capabilities.entities.specimens.readable).toContain('secret')
    const entity = body.model.entities.specimens
    expect(entity.fields.state).toMatchObject({ sensitive: true })
    expect(entity.fields.state).not.toHaveProperty('values')
    expect(entity.fields.count.ui).not.toHaveProperty('signedBy')
    expect(entity.fields.ratio.ui?.signedBy).toEqual({ field: 'name', negativeValue: 'public' })
    for (const schema of [entity.writeSchema, entity.updateSchema]) expect(schema.properties).toHaveProperty('state')
    const displays = [entity, body.model.ui?.entities?.specimens,
      ...(provider ? [body.console?.entities.specimens, body.console?.modelUi?.entities?.specimens] : [])]
    for (const hints of displays) {
      expect(hints?.list?.views?.map(view => view.id)).toEqual(['public'])
      expect(hints?.list?.search).toEqual(['name'])
      expect(hints?.list?.filter).toEqual({ name: { kind: 'text', placement: 'panel', operators: ['contains'] } })
      expect(hints?.list?.sort).toEqual({ count: { fields: ['count'] } })
      expect(hints?.list).not.toHaveProperty('defaultSort')
      expect(hints?.detail?.summary).toEqual([])
      expect(hints?.detail?.relations?.children).toEqual({ columns: ['name'] })
      expect(hints?.detail?.groups?.map(group => group.id)).toEqual(['public'])
      expect(hints?.detail?.groups?.[0].fields).toEqual([{ field: 'ratio', when: { field: 'enabled', eq: false } }])
    }
    expect(body.console === null).toBe(!provider)
    if (provider) {
      expect(body.console?.entities.specimens.fields?.count).not.toHaveProperty('signedBy')
      expect(body.console?.pages.find(page => page.id === 'sensitive_widgets')?.widgets?.map(widget => widget.id)).toEqual(['public'])
    }
    expect(JSON.stringify(body), role).not.toContain(canary)
  }
})

it.each([false, true])('write literals require readable fields and retain sensitivity through conversion, provider=%s', async provider => {
  const canary = 'W27_PRIVATE_ENUM_CHOICES_75291'
  const base = fixture()
  await start(defineInstance({ ...base,
    plugins: [...plugins, ...(provider ? [consoleUI()] : []), { name: 'read-name-only', version: '1', fieldMask: (_entity, scope) => scope.role === 'owner' ? ['id', 'name', 'secret_choice'] : ['id', 'name'] }],
    permissions: { ...base.permissions, viewer: { specimens: ['read', 'create', 'update'] } },
    entities: { specimens: { ...base.entities.specimens, fields: { ...base.entities.specimens.fields,
      state: { type: 'enum', required: true, values: [canary], default: canary },
      secret_choice: { type: 'enum', sensitive: true, values: [canary], default: canary },
    } } },
  }))
  const body = await contract('viewer')
  expect(body.capabilities.entities.specimens.readable).toEqual(['id', 'name'])
  expect(Object.keys(body.model.entities.specimens.fields)).toEqual(['id', 'name'])
  for (const schema of [body.model.entities.specimens.writeSchema, body.model.entities.specimens.updateSchema]) {
    for (const field of ['state', 'secret_choice']) {
      expect(schema.properties).toHaveProperty(field)
      expect(JSON.stringify((schema.properties as any)[field])).not.toContain(canary)
    }
    expect((schema.properties as any).secret_choice.sensitive).toBe(true)
  }
  expect(JSON.stringify(body)).not.toContain(canary)
  await env.DB.prepare("UPDATE memberships SET role='owner' WHERE user_id='viewer'").run()
  // Even a readable sensitive enum must never disclose its validation literals.
  const owner = await contract('viewer')
  expect(owner.model.entities.specimens.fields.secret_choice).toMatchObject({ sensitive: true })
  expect(owner.model.entities.specimens.fields.secret_choice).not.toHaveProperty('values')
  expect(JSON.stringify(owner)).not.toContain(canary)
})

it.each(['entity', 'id', 'display', 'dependency', 'sensitive_hop', 'sensitive_display', 'sensitive_dependency', 'allowed'] as const)('every provider label/search/order dependency requires target %s access', async denial => {
  const canary = 'W27_LABEL_FILTER_CANARY_71338'
  const base = fixture()
  const queries = [
    { labelWhere: { parent_id: { contains: canary } } },
    { search: { text: canary, fields: ['parent_id'] } },
    { orderBy: [{ field: 'parent_id', dir: 'asc' as const, label: true }] },
    { labels: ['parent_id'] },
    ...(['entity', 'id', 'sensitive_hop', 'allowed'].includes(denial) ? [
      { where: { parent_id: { eq: canary } } },
      { orderBy: [{ field: 'parent_id', dir: 'asc' as const }] },
    ] : []),
  ]
  await start(defineInstance({ ...base,
    plugins: [...plugins, consoleUI(), { name: 'target-display', version: '1', requires: { console: '^1' },
      fieldMask(entity) { return entity === 'vaults' ? denial === 'id' ? ['name'] : denial === 'display' ? ['id'] : denial === 'sensitive_dependency' ? ['id', 'name', 'private_value'] : ['id', 'name'] : ['id', 'name', 'parent_id'] },
      contributes: { console: { pages: [{ id: 'dependencies', path: '/dependencies', label: 'Dependencies',
        widgets: queries.map((dependencies, index) => ({ id: `dependency_${index}`, label: 'Dependent widget', kind: 'table' as const, columns: ['name'],
          query: { entity: 'specimens', select: ['id', 'name'], limit: 1, ...dependencies } })) }] } },
    }],
    entities: {
      specimens: { ...base.entities.specimens, relations: { parent: { entity: 'vaults', field: 'parent_id' } },
        fields: { ...base.entities.specimens.fields, parent_id: { type: 'ref', entity: 'vaults', sensitive: denial === 'sensitive_hop' } } },
      vaults: { displayField: 'name', ...(['dependency', 'sensitive_dependency'].includes(denial) ? { label: 'private_value' } : {}),
        fields: { name: { type: 'string', sensitive: denial === 'sensitive_display', ...(['dependency', 'sensitive_dependency'].includes(denial) ? { readOnly: true } : {}) },
          private_value: { type: 'string', sensitive: denial === 'sensitive_dependency' } } },
    },
    permissions: { owner: { specimens: ['read'], vaults: ['read'] }, viewer: { specimens: ['read'], ...(denial === 'entity' ? {} : { vaults: ['read'] }) } },
    policies: { specimens: { owner: 'all', viewer: { where: {}, fields: ['name', 'parent_id'] } }, vaults: { owner: 'all', viewer: { where: {}, fields: ['name', 'private_value'] } } },
  }))
  const body = await contract('viewer')
  if (denial.startsWith('sensitive_')) {
    expect(body.capabilities.entities.specimens.readable).toContain('parent_id')
    expect(body.model.entities.vaults.fields).toHaveProperty('name')
    if (denial === 'sensitive_dependency') expect(body.model.entities.vaults.fields).toHaveProperty('private_value')
  }
  const page = body.console?.pages.find(page => page.id === 'dependencies')
  if (denial === 'allowed') {
    expect(page?.widgets?.map(widget => widget.id)).toEqual(['dependency_0', 'dependency_1', 'dependency_2', 'dependency_3', 'dependency_4', 'dependency_5'])
    expect(JSON.stringify(body)).toContain(canary)
  } else {
    expect(page).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain(canary)
  }
})

it('fully resolved graphs redact private anchors/pointers/aliases while retaining public literals', async () => {
  const input = z.object({}).meta({
    $id: 'https://local.invalid/public',
    properties: {
      anchor: { $ref: '#public', default: 'public default', description: 'Public input', 'x-ui': { kind: 'input' } },
      pointer: { $ref: '#/%24defs/public', const: 'public constant', pattern: '^public' },
      absolute: { $ref: 'https://local.invalid/public#public', enum: ['public choice'] },
      privateAnchor: { type: 'object', properties: { password: { $ref: '#private' } }, default: { password: secret } },
      privatePointer: { type: 'object', properties: { password: { $ref: '#/%24defs/private%7E1target' } }, const: { password: secret } },
      privateContext: { $ref: '#/$defs/privateAlias', sensitive: true },
      publicAlias: { $ref: '#/$defs/privateAlias', description: secret },
    },
    $defs: {
      public: { $anchor: 'public', type: 'string', description: 'Public definition' },
      private: { $anchor: 'private', type: 'string', sensitive: true, default: secret, description: secret },
      'private/target': { type: 'string', sensitive: true, default: secret, description: secret },
      privateAlias: { $ref: '#/$defs/aliasTarget', description: secret },
      aliasTarget: { type: 'string', default: secret, description: secret },
    },
  })
  await start(defineInstance({ ...fixture(), commands: [command.name] }), {
    commands: new Map([[command.name, { ...command, input }]]), workflows: new Map([[workflow.name, { ...workflow, input }]]),
  })
  const body = await contract()
  for (const schema of [body.model.commands[0].inputSchema, body.model.workflows[0].inputSchema]) {
    expect(schema.properties).toMatchObject({
      anchor: { default: 'public default', description: 'Public input', 'x-ui': { kind: 'input' } },
      pointer: { const: 'public constant', pattern: '^public' }, absolute: { enum: ['public choice'] },
    })
    expect((schema.$defs as any).public.description).toBe('Public definition')
    expect(JSON.stringify(schema)).not.toContain(secret)
  }
})

it('runtime enum dictionaries include only readable non-sensitive values in each language', async () => {
  const base = fixture()
  await start(defineInstance({ ...base,
    enumLabels: {
      en: { value_new: 'New', value_new_specimens: 'New specimen', value_hidden: secret, value_private: secret, unrelated: secret },
      cs: { value_new: 'Nový', value_new_specimens: 'Nový vzorek', value_hidden: secret, value_private: secret, unrelated: secret },
    },
    entities: {
      specimens: { ...base.entities.specimens, fields: { ...base.entities.specimens.fields,
        hidden_state: { type: 'enum', sensitive: true, values: ['hidden'] },
      } },
      vaults: { displayField: 'state', fields: { state: { type: 'enum', values: ['private'] } } },
    },
    permissions: { ...base.permissions, owner: { ...base.permissions.owner, vaults: ['read'] } },
    policies: { ...base.policies, vaults: { owner: 'all', viewer: 'none' } },
  }))
  const body = await contract('viewer')
  expect(body.model.enumLabels).toEqual({
    en: { value_new: 'New', value_new_specimens: 'New specimen' },
    cs: { value_new: 'Nový', value_new_specimens: 'Nový vzorek' },
  })
  expect(JSON.stringify(body.model.enumLabels)).not.toContain(secret)
})

it('explicit entity and field captions survive computed display synthesis and authority projection', async () => {
  const base = fixture()
  await start(defineInstance({ ...base,
    entities: { specimens: { ...base.entities.specimens, displayField: Fn.concat('name', Q.value('!')).serialize() } },
    enumLabels: { cs: { entity_specimens: 'Vzorky', entitySingular_specimens: 'vzorek', entityObject_specimens: 'vzorek',
      field_computed_display_specimens: 'Popis vzorku', field_name_specimens: 'Název vzorku', field_id_specimens: 'Číslo vzorku', field_secret_specimens: 'Důvěrný údaj' } },
  }))
  const body = await contract('viewer')
  expect(body.model.enumLabels?.cs).toMatchObject({ entity_specimens: 'Vzorky', entitySingular_specimens: 'vzorek', entityObject_specimens: 'vzorek', field_name_specimens: 'Název vzorku', field_id_specimens: 'Číslo vzorku' })
  const owner = await contract('owner')
  expect(owner.model.enumLabels?.cs).toMatchObject({ field_computed_display_specimens: 'Popis vzorku', listField_computed_display_specimens: 'Popis vzorku' })
  // The field is sensitive: its name follows the grant on the field, never the role that has none.
  expect(body.model.enumLabels?.cs).not.toHaveProperty('field_secret_specimens')
  expect(owner.model.enumLabels?.cs).toHaveProperty('field_secret_specimens', 'Důvěrný údaj')
})

it('projects field help only for authorized literal fields, ignoring unknown keys like field captions', async () => {
  const base = fixture()
  await start(defineInstance({ ...base, enumLabels: { en: {
    fieldHelp_name_specimens: 'Enter the specimen name', fieldHelp_secret_specimens: secret,
    fieldHelp_note_specimens: 'Additional details',
    fieldHelp_unknown_specimens: 'Unknown help', field_unknown_specimens: 'Unknown caption',
    fieldHelp_name_unknown: 'Unknown entity',
  } } }))
  const body = await contract('viewer')
  expect(body.model.enumLabels?.en).toEqual({ fieldHelp_name_specimens: 'Enter the specimen name' })
  const owner = await contract('owner')
  expect(owner.model.enumLabels?.en).toEqual({ fieldHelp_name_specimens: 'Enter the specimen name', fieldHelp_note_specimens: 'Additional details' })
})

it.each(['provider', 'link', 'id-mask', 'entity-read', 'resource-read', 'organization-read'] as const)('rowAccess read authority stays fail-closed for %s denial', async denial => {
  const source = workerAccessFixture()
  source.plugins = [...source.plugins!, consoleUI(), {
    name: 'status-read-denials', version: '1',
    fieldMask: entity => entity === 'worker' && denial === 'id-mask' ? ['name'] : fieldsFor(source, entity),
    commandGuard: command => denial === 'resource-read' && 'system' in command.permission && command.permission.system === 'invitations.read'
      || denial === 'entity-read' && 'entity' in command.permission && command.permission.entity === 'worker' && command.permission.operation === 'read'
      ? { allow: false, code: 'permission_denied' } : { allow: true },
  }]
  source.ui = { entities: { worker: { list: { rowAccess: { placement: 'toolbar' }, views: [{ id: 'linked', label: 'Linked', where: {}, rowAccess: 'signed_in' }] } } } }
  if (denial === 'organization-read') source.effectiveAccess = { ...source.effectiveAccess!, system: source.effectiveAccess!.system.map(rule => rule.role === 'admin' && rule.action === 'invitations.read' ? { ...rule, decision: 'deny' } : rule) }
  const current: Scope = { role: 'admin', organizationId: 'org-a', correlationId: 'synthetic-read-denial', actor: { type: 'user', id: 'admin' } }
  scopeOperations.set(current, { operations: null })
  await loadActorProjection(source, current, async <T>() => ({ id: 'admin', name: 'Admin', user_id: 'admin', organization_id: 'org-a', role: 'admin' }) as T)
  const kernel = new KernelRegistry(source)
  const hasProvider = kernel.providers.has.bind(kernel.providers)
  if (denial === 'provider') vi.spyOn(kernel.providers, 'has').mockImplementation(name => name !== 'members' && hasProvider(name))
  if (denial === 'link') kernel.config.entities.worker.fields.user.userLink = false
  // Isolate the organization grant from the independently tested resource guard.
  if (denial === 'organization-read') vi.spyOn(kernel, 'resourcePermission').mockImplementation(() => {})
  const body = consoleModel(kernel, current)
  expect(body.model.entities.worker?.rowAccess).not.toBe(true)
  expect(body.model.entities.worker?.list?.rowAccess).toBeUndefined()
  expect(body.model.entities.worker?.list?.views?.some(view => view.id === 'linked')).not.toBe(true)
  for (const input of [{ rowAccess: 'signed_in' }, { view: 'linked' }]) expect(() => validateQuery(kernel, current, { entity: 'worker', select: ['id'], ...input })).toThrow()
  vi.restoreAllMocks()
})

it('E2 redacts action destinations and caption dictionaries through the final core projection', () => {
  const config = fixture()
  const navigation = [
    { id: 'open', placement: 'sidebar' as const, label: 'open', entity: 'specimens' },
    { id: 'owner', placement: 'sidebar' as const, label: 'owner', entity: 'specimens', roles: ['owner'] },
    { id: 'private-view', placement: 'sidebar' as const, label: secret, entity: 'specimens', view: 'private' },
  ]
  const actions = [
    { id: 'open', label: 'openAction', description: 'openDescription', primary: true as const, target: { navigation: 'open' } },
    { id: 'owner', label: secret, description: 'deniedDescription', target: { navigation: 'owner' } },
    { id: 'private-view', label: secret, target: { navigation: 'private-view' } },
    { id: 'create', label: 'createAction', target: { create: 'specimens' } },
    { id: 'command', label: 'commandAction', target: { command: 'specimens/collect' } },
  ]
  const collect = defineCommand({ name: 'specimens/collect', input: z.object({ parent: z.string().meta({ referenceEntity: 'hidden' }) }),
    permission: { entity: 'specimens', operation: 'update' }, plan: () => ({ rules: [], result: { status: 200, body: {} }, event: { operation: 'test', entity: 'clients', entityId: 'synthetic' } }) })
  const provider = { name: 'external-console', version: '1', provides: { console: '1.x' as const }, validateConsole() {}, consoleRegistry: () => ({ navigation,
    pages: [{ id: 'quick', label: 'Quick', path: '/quick', renderer: 'custom', actions }], entities: { specimens: { list: { views: [{ id: 'private', label: secret, where: { secret: { eq: secret } } }] } } },
  }) }
  const kernel = new KernelRegistry({ ...config, commands: ['specimens/collect'], enumLabels: { en: { openAction: 'Open', openDescription: 'Browse', [secret]: secret, deniedDescription: secret, createAction: 'Create', commandAction: secret } }, plugins: [...config.plugins!, provider] }, { commands: new Map([[collect.name, collect]]) })
  const scope: Scope = { organizationId: 'org-a', role: 'viewer', actor: { type: 'user', id: 'viewer' }, correlationId: 'actions' }
  scopeOperations.set(scope, { operations: null })
  const body = consoleModel(kernel, scope)
  expect(body.console?.pages[0].actions).toEqual([actions[0]])
  expect(body.model.enumLabels?.en).toMatchObject({ openAction: 'Open', openDescription: 'Browse' })
  expect(JSON.stringify(body)).not.toContain(secret)
  expect(body.model.enumLabels?.en ?? {}).not.toHaveProperty('createAction')
})

it.each(['reference', 'sensitive', 'hidden'])('E2 omits actions with unavailable required %s command inputs and their captions', async kind => {
  const input = kind === 'reference' ? z.string().meta({ referenceEntity: 'hidden' }) : kind === 'sensitive' ? z.string().meta({ sensitive: true }) : z.string().meta({ 'x-ui': { hidden: true } })
  const command = defineCommand({ name: 'specimens/collect', input: z.object({ value: input }), permission: { entity: 'specimens', operation: 'update' }, plan: () => ({ rules: [], result: { status: 200, body: {} }, event: { operation: 'test', entity: 'clients', entityId: 'synthetic' } }) })
  const base = fixture()
  const action = { id: 'collect', label: secret, description: 'privateDescription', primary: true as const, target: { command: command.name } }
  await start(defineInstance({ ...base, commands: [command.name], enumLabels: { en: { [secret]: secret, privateDescription: secret } }, plugins: [...base.plugins!, consoleUI(), {
    name: 'actions', version: '1', requires: { console: '^1' }, contributes: { console: { pages: [{ id: 'quick', path: '/quick', label: 'Quick', renderer: 'custom', actions: [action] }] } },
  }] }), { commands: new Map([[command.name, command]]) })
  const body = await contract()
  expect(body.console?.pages.find(page => page.id === 'quick')?.actions).toEqual([])
  expect(JSON.stringify(body.console)).not.toContain(secret)
  expect(body.model.enumLabels?.en ?? {}).not.toHaveProperty('privateDescription')
  expect(body.model.enumLabels?.en ?? {}).not.toHaveProperty(secret)
})

// The same nested form must be checked before provider disclosure and after a raw provider.
it.each([false, true].flatMap(raw => ['tuple', 'rest', 'nested', 'array', 'union', 'intersection', 'alias'].map((kind, index) => ({ raw, kind, index }))))('E2 checks required $kind reference edges and dictionaries, raw=$raw', ({ raw, index }) => {
  const reference = z.string().meta({ referenceEntity: 'archives' })
  const inputs = [
    z.tuple([reference]),
    z.tuple([z.string()], reference),
    z.tuple([z.object({ destination: reference })]),
    z.array(z.tuple([reference])),
    z.union([z.tuple([reference]), z.string()]),
    z.object({ details: z.intersection(z.object({ destination: reference }), z.object({ note: z.string() })) }),
    // Local aliases must resolve against the same input document.
    z.object({ first: reference, second: reference }).meta({ properties: { first: { $ref: '#/$defs/destination' }, second: { $ref: '#/$defs/destination' } } }),
  ]
  const input = inputs[index]
  let masked = false
  const base = fixture()
  const command = defineCommand({ name: 'specimens/collect', input: z.object({ destinations: input }).meta({ $defs: { destination: { type: 'string', referenceEntity: 'archives' } } }),
    permission: { entity: 'specimens', operation: 'update' }, plan: () => ({ rules: [], result: { status: 200, body: {} }, event: { operation: 'test', entity: 'specimens', entityId: 'synthetic' } }) })
  const action = { id: 'collect', label: 'collectCaption', description: 'collectHelp', primary: true as const, target: { command: command.name } }
  const page = { id: 'quick', path: '/quick', label: 'Quick', renderer: 'custom', actions: [action] }
  const provider = raw ? { name: 'raw-console', version: '1', provides: { console: '1.x' as const }, validateConsole() {},
    consoleRegistry: () => ({ navigation: [], pages: [page], entities: {} }) } : consoleUI()
  const kernel = new KernelRegistry(defineInstance({ ...base, commands: [command.name],
    entities: { ...base.entities, archives: { fields: { name: { type: 'string' } } } },
    permissions: { ...base.permissions, owner: { ...base.permissions.owner, archives: ['read'] } },
    policies: { ...base.policies, archives: { owner: 'all' } },
    enumLabels: { en: { collectCaption: 'Collect', collectHelp: 'Collect records' }, cs: { collectCaption: 'Shromáždit', collectHelp: 'Shromáždit záznamy' } },
    plugins: [...base.plugins!, provider, { name: 'tuple-inputs', version: '1',
      fieldMask: entity => masked && entity === 'archives' ? ['name'] : entity === 'archives' ? ['id', 'version', 'name'] : fieldsFor(base, entity),
      ...(raw ? {} : { requires: { console: '^1' as const }, contributes: { console: { pages: [page] } } }),
    }],
  }), { commands: new Map([[command.name, command]]) })
  const current = (): Scope => {
    const scope: Scope = { organizationId: 'org-a', role: 'owner', actor: { type: 'user', id: 'owner' }, correlationId: `tuple-${index}` }
    scopeOperations.set(scope, { operations: null })
    return scope
  }
  expect(consoleModel(kernel, current()).console?.pages.find(page => page.id === 'quick')?.actions, `allowed input ${index}`).toEqual([action])
  masked = true
  if (!raw) expect.soft(consoleRegistry(kernel.config, current()).pages.find(page => page.id === 'quick')?.actions, `provider input ${index}`).toEqual([])
  const body = consoleModel(kernel, current())
  expect(body.capabilities.entities.archives.readable).not.toContain('id')
  expect.soft(body.console?.pages.find(page => page.id === 'quick')?.actions, `final input ${index}`).toEqual([])
  for (const dictionary of Object.values(body.model.enumLabels ?? {})) {
    expect.soft(dictionary, `caption input ${index}`).not.toHaveProperty('collectCaption')
    expect.soft(dictionary, `description input ${index}`).not.toHaveProperty('collectHelp')
  }
})

it('E2 refresh removes revoked navigation/actions/captions and unavailable required CRUD fields', async () => {
  let denied = false
  const base = fixture()
  const actions = [
    { id: 'new', label: 'newAction', description: 'newDescription', primary: true as const, target: { create: 'specimens' } },
    { id: 'browse', label: 'browseAction', target: { navigation: 'entity.specimens' } },
  ]
  await start(defineInstance({ ...base, enumLabels: { cs: { newAction: 'Nový', newDescription: 'Vytvořit záznam', browseAction: 'Procházet' } }, plugins: [...base.plugins!, consoleUI(), {
    name: 'actions', version: '1', requires: { console: '^1' }, contributes: { console: { pages: [{ id: 'quick', path: '/quick', label: 'Quick', renderer: 'custom', actions }] } },
    commandGuard: () => denied ? { allow: false, code: 'permission_denied' } : { allow: true },
  }] }))
  const allowed = await contract()
  expect(allowed.console?.pages.find(page => page.id === 'quick')?.actions).toEqual(actions)
  expect(allowed.model.enumLabels?.cs).toMatchObject({ newAction: 'Nový', newDescription: 'Vytvořit záznam', browseAction: 'Procházet' })
  denied = true
  const revoked = await contract()
  expect(revoked.console?.pages.find(page => page.id === 'quick')?.actions).toEqual([])
  for (const key of ['newAction', 'newDescription', 'browseAction']) expect(revoked.model.enumLabels?.cs ?? {}).not.toHaveProperty(key)
  denied = false
  expect((await contract()).console?.pages.find(page => page.id === 'quick')?.actions).toEqual(actions)

  // A required reference cannot be supplied when its destination is unreadable.
  const config = defineInstance({ ...base, entities: { ...base.entities, archives: { fields: { title: { type: 'string' } } }, specimens: { ...base.entities.specimens, fields: { ...base.entities.specimens.fields, required_archive: { type: 'ref', entity: 'archives', required: true } } } }, ui: { entities: { specimens: { form: { create: { fields: ['name', 'required_archive'] } } } } }, plugins: [...base.plugins!, consoleUI(), {
    name: 'restricted-create', version: '1', requires: { console: '^1' }, contributes: { console: { pages: [{ id: 'quick', path: '/quick', label: 'Quick', renderer: 'custom', actions }] } },
  }] })
  const kernel = new KernelRegistry(config)
  const scope: Scope = { organizationId: 'org-a', role: 'owner', actor: { type: 'user', id: 'owner' }, correlationId: 'required-fields' }
  scopeOperations.set(scope, { operations: null })
  expect(consoleModel(kernel, scope).console?.pages.find(page => page.id === 'quick')?.actions).toEqual([actions[1]])
})

it.each([false, true])('E4 projects authorized targets after view grants and live field masks, raw=%s', raw => {
  const base = fixture()
  let masked = false
  const where = { state: { eq: 'new' } }
  const widgets = [
    { id: 'count', label: 'Count', kind: 'stat' as const, query: { entity: 'specimens', where }, aggregate: { fn: 'count' as const }, drilldown: { view: 'new_items' } },
    { id: 'unfiltered', label: 'All', kind: 'stat' as const, query: { entity: 'specimens' }, aggregate: { fn: 'count' as const }, drilldown: { view: 'all' } },
    { id: 'private', label: 'Private', kind: 'stat' as const, query: { entity: 'specimens', where: { secret: { eq: secret } } }, aggregate: { fn: 'count' as const }, drilldown: { view: 'private' } },
  ]
  const entities = { specimens: { list: { views: [{ id: 'all', label: 'All', where: {} }, { id: 'new_items', label: 'New', where }, { id: 'private', label: 'Private', where: { secret: { eq: secret } } }] } } }
  const pages = [{ id: 'matching', path: '/matching', label: 'Matching', widgets }]
  const provider = raw ? { name: 'raw-matching', version: '1', provides: { console: '1.x' as const }, validateConsole() {}, consoleRegistry: () => ({ entities, pages, navigation: [] }) }
    : { name: 'matching', version: '1', requires: { console: '^1' as const }, contributes: { console: { entities, pages } } }
  const kernel = new KernelRegistry({ ...base, ...(raw ? { ui: { ...base.ui, entities } } : {}), plugins: [...base.plugins!, ...(raw ? [] : [consoleUI()]), provider, {
    name: 'live-mask', version: '1', fieldMask: () => masked ? ['id', 'name'] : ['id', 'name', 'state', 'count', 'secret'],
  }] })
  const scope: Scope = { organizationId: 'org-a', role: 'viewer', actor: { type: 'user', id: 'viewer' }, correlationId: 'matching' }
  scopeOperations.set(scope, { operations: null })
  const project = () => consoleModel(kernel, scope)
  const before = JSON.stringify(pages)
  expect(project().console?.pages.find(page => page.id === 'matching')?.widgets?.map(widget => [widget.id, widget.drilldown])).toEqual([
    ['count', { view: 'new_items' }], ['unfiltered', { view: 'all' }],
  ])
  expect(JSON.stringify(project())).not.toContain(secret)
  masked = true
  const reduced = project()
  expect(reduced.console?.entities.specimens.list?.views?.map(view => view.id)).toEqual(['all'])
  expect(reduced.console?.pages.find(page => page.id === 'matching')?.widgets?.map(widget => [widget.id, widget.drilldown])).toEqual([['unfiltered', { view: 'all' }]])
  masked = false
  expect(project().console?.pages.find(page => page.id === 'matching')?.widgets?.[0].drilldown).toEqual({ view: 'new_items' })
  expect(JSON.stringify(pages)).toBe(before)
})
it.each(['missing', 'private', 'mismatch', 'rowAccess', 'search', 'labelWhere', 'cross-entity', 'raw-url', 'extra-key'])('E4 removes unsupported raw-provider target metadata without changing readable widgets: %s', kind => {
  const base = fixture()
  const views = [{ id: 'all', label: 'All', where: {} }, { id: 'private', label: 'Private', where: { secret: { eq: secret } } },
    { id: 'filtered', label: 'Filtered', where: { state: { eq: 'new' } } }, { id: 'row_access', label: 'Row access', where: {}, rowAccess: 'signed_in' as const }]
  const drilldown = kind === 'raw-url' ? { view: 'https://example.test' } : kind === 'extra-key' ? { view: 'all', url: secret }
    : { view: kind === 'private' ? 'private' : kind === 'mismatch' ? 'filtered' : kind === 'rowAccess' ? 'row_access' : kind === 'cross-entity' || kind === 'missing' ? 'missing' : 'all' }
  const widget = { id: 'safe', label: 'Safe', kind: 'table' as const, columns: ['name'], query: { entity: 'specimens', select: ['id', 'name'], limit: 1,
    ...(kind === 'search' ? { search: { text: 'public', fields: ['name'] } } : {}), ...(kind === 'labelWhere' ? { labelWhere: { parent_id: { contains: 'public' } } } : {}),
  }, drilldown }
  const provider = { name: 'raw-matching', version: '1', provides: { console: '1.x' as const }, validateConsole() {}, consoleRegistry: () => ({ entities: { specimens: { list: { views } }, other: { list: { views: [{ id: 'missing', label: 'Other', where: {} }] } } },
    pages: [{ id: 'matching', path: '/matching', label: 'Matching', widgets: [widget] }], navigation: [] }) }
  const kernel = new KernelRegistry({ ...base, plugins: [...base.plugins!, provider] })
  const scope: Scope = { organizationId: 'org-a', role: 'owner', actor: { type: 'user', id: 'owner' }, correlationId: 'matching' }
  scopeOperations.set(scope, { operations: null })
  const body = consoleModel(kernel, scope)
  const projected = body.console?.pages.find(page => page.id === 'matching')?.widgets?.[0]
  expect(projected?.id).toBe('safe')
  expect(projected).not.toHaveProperty('drilldown')
  expect(JSON.stringify(body)).not.toContain(secret)
})
it.each([false, true])('E4 same-name scalar ref and relation targets follow nested grants: nested=%s', nested => {
  const base = fixture()
  let denied = false
  const where = nested ? { parent_id: { state: { eq: 'new' } } } : { parent_id: { eq: 'parent-id' } }
  const widget = { id: 'count', label: 'Count', kind: 'stat' as const, query: { entity: 'specimens', where }, aggregate: { fn: 'count' as const }, drilldown: { view: 'named' } }
  const kernel = new KernelRegistry({ ...base,
    entities: { specimens: { ...base.entities.specimens, relations: { ...base.entities.specimens.relations, parent_id: { entity: 'specimens', field: 'parent_id' } } } },
    plugins: [...base.plugins!, consoleUI(), { name: 'matching', version: '1', requires: { console: '^1' },
      fieldMask: () => denied ? ['id', 'name', 'parent_id'] : ['id', 'name', 'parent_id', 'state'],
      contributes: { console: { entities: { specimens: { list: { views: [{ id: 'named', label: 'Named', where }] } } }, pages: [{ id: 'matching', path: '/matching', label: 'Matching', widgets: [widget] }] } },
    }],
  })
  const scope: Scope = { organizationId: 'org-a', role: 'owner', actor: { type: 'user', id: 'owner' }, correlationId: 'matching' }
  scopeOperations.set(scope, { operations: null })
  expect(consoleModel(kernel, scope).console?.pages.find(page => page.id === 'matching')?.widgets?.[0].drilldown).toEqual({ view: 'named' })
  denied = true
  const page = consoleModel(kernel, scope).console?.pages.find(page => page.id === 'matching')
  expect(page?.widgets?.[0]?.drilldown).toEqual(nested ? undefined : { view: 'named' })
})
it('E4 count and sum retain contributing-record scope, row policies, org scope and result wire shapes', async () => {
  const base = fixture()
  const where = { state: { eq: 'new' } }
  const target = { view: 'new_items' }
  await start(defineInstance({ ...base,
    policies: { specimens: { ...base.policies!.specimens, owner: { where: { enabled: { eq: true } } } } },
    plugins: [...base.plugins!, consoleUI(), { name: 'matching', version: '1', requires: { console: '^1' }, contributes: { console: {
      pages: [{ id: 'matching', path: '/matching', label: 'Matching', widgets: [
        { id: 'count', label: 'Count', kind: 'stat', query: { entity: 'specimens', where }, aggregate: { fn: 'count' }, drilldown: target },
        { id: 'sum', label: 'Sum', kind: 'stat', query: { entity: 'specimens', where }, aggregate: { fn: 'sum', field: 'count' }, drilldown: target },
        { id: 'table', label: 'Table', kind: 'table', query: { entity: 'specimens', select: ['id', 'count'], limit: 1, where }, columns: ['count'], drilldown: target },
      ] }],
    } } }],
  }))
  for (const [id, org, state, enabled, count] of [
    ['one', 'org-a', 'new', 1, 1], ['two', 'org-a', 'new', 1, 2], ['three', 'org-a', 'new', 1, 3],
    ['done', 'org-a', 'done', 1, 100], ['denied', 'org-a', 'new', 0, 100], ['foreign', 'org-b', 'new', 1, 100],
  ]) await env.DB.prepare('INSERT INTO specimens (id,organization_id,name,state,enabled,count,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').bind(id, org, id, state, enabled, count, 'now', 'now').run()
  const response = await request('/o/org-a/console-pages/matching')
  expect(response.status).toBe(200)
  const result = await response.json() as import('../src/console-contract').ConsolePageResult
  expect(result.widgets.slice(0, 2)).toEqual([{ id: 'count', label: 'Count', kind: 'stat', value: 3 }, { id: 'sum', label: 'Sum', kind: 'stat', value: 6 }])
  expect(result.widgets[2]).toMatchObject({ kind: 'table', data: [{ count: expect.any(Number) }] })
  const listed = await request('/query', 'owner', 'POST', { entity: 'specimens', select: ['id', 'count'], limit: 10, view: 'new_items' })
  expect(listed.status).toBe(200)
  const records = await listed.json() as { data: { count: number }[] }
  expect(records.data).toHaveLength(3)
  expect(records.data.reduce((sum, row) => sum + row.count, 0)).toBe(6)
  expect(JSON.stringify(result)).not.toMatch(/drilldown|foreign|denied/)
  expect((await request('/o/org-b/console-pages/matching')).status).toBe(403)
})


it.each(['membership', 'https://example.test/destination', '/o/org-b/e/measurements', 'unknown_named', 'denied'])('E4 raw-provider destinations use effective authorized views: %s', mode => {
  const base = fixture()
  const open = { state: { eq: 'new' } }
  const closed = { state: { eq: 'done' } }
  const destination = mode === 'membership' || mode === 'denied' ? 'chosen' : mode
  const effectiveWhere = mode === 'denied' ? { note: { eq: 'hidden operand' } } : open
  const suppliedWhere = mode === 'denied' ? {} : mode === 'membership' ? closed : open
  const widget = { id: 'reading', label: 'Reading', kind: 'table' as const, columns: ['name'],
    query: { entity: 'specimens', select: ['id', 'name'], limit: 1, where: suppliedWhere }, drilldown: { view: destination } }
  const kernel = new KernelRegistry({ ...base,
    ui: { entities: { specimens: { list: { views: [{ id: 'chosen', label: 'Chosen', where: effectiveWhere }] } } } },
    plugins: [...base.plugins!, { name: 'raw-destination', version: '1', provides: { console: '1.x' }, validateConsole() {},
      consoleRegistry: () => ({ entities: { specimens: { list: { views: [{ id: destination, label: 'Supplied', where: suppliedWhere }] } } },
        navigation: [], pages: [{ id: 'readings', path: '/readings', label: 'Readings', widgets: [widget] }] }),
    }],
  })
  const scope: Scope = { organizationId: 'org-a', role: 'viewer', actor: { type: 'user', id: 'viewer' }, correlationId: 'destination' }
  scopeOperations.set(scope, { operations: null })
  const query = { entity: 'specimens', select: ['id', 'name'], limit: 1, view: destination }
  if (mode === 'membership') {
    expect(listPredicate(kernel, validateQuery(kernel, scope, query).query).where).toEqual(open)
    expect(widget.query.where).toEqual(closed)
  } else expect(() => validateQuery(kernel, scope, query)).toThrow()
  const projected = consoleModel(kernel, scope).console?.pages.find(page => page.id === 'readings')?.widgets
  const { drilldown: _target, ...readable } = widget
  expect(projected).toEqual([readable])
  expect(JSON.stringify(consoleModel(kernel, scope))).not.toContain('hidden operand')
})

it.each([false, true])('C7 projection carries collapsed %s and prunes unauthorized section fields', async collapsed => {
  const config = fixture()
  config.ui!.entities!.specimens.sections = [
    { id: 'main', label: 'Main fields', fields: ['name', 'note'], collapsed },
    { id: 'private', label: 'Private fields', fields: ['count'], collapsed: true },
  ]
  await start(defineInstance({ ...config, plugins: [...plugins, consoleUI()] }))
  const body = await contract('viewer')
  const expected = [{ id: 'main', label: 'Main fields', fields: ['name'], collapsed }]
  expect(body.model.entities.specimens.sections).toEqual(expected)
  expect(body.console?.entities.specimens.sections).toEqual(expected)
})

function sectionCaptionFixture() {
  const config = fixture()
  config.enumLabels = {
    en: { section_main: 'Registration details', section_private: 'Private details' },
    cs: { section_main: 'Registrační údaje', section_private: 'Soukromé údaje' },
  }
  config.ui!.entities!.specimens.sections = [
    { id: 'main', label: 'section_main', fields: ['name', 'note'], collapsed: true },
    { id: 'private', label: 'section_private', fields: ['count'], collapsed: true },
    { id: 'untranslated', label: 'section_untranslated', fields: ['state'] },
  ]
  return config
}

it.each(['en', 'cs'])('C7 authorized form section caption enters the %s dictionary', async language => {
  const config = sectionCaptionFixture()
  await start(config)
  const body = await contract('viewer')
  expect(body.model.entities.specimens.sections?.find(section => section.id === 'main')?.fields).toEqual(['name'])
  expect(body.model.enumLabels?.[language]?.section_main).toBe(config.enumLabels![language].section_main)
})

it.each(['en', 'cs'])('C7 form section with only unauthorized fields excludes its caption from the %s dictionary', async language => {
  const config = sectionCaptionFixture()
  await start(config)
  expect((await contract()).model.enumLabels?.[language]?.section_private).toBe(config.enumLabels![language].section_private)
  const body = await contract('viewer')
  expect(body.model.entities.specimens.sections?.map(section => section.id)).not.toContain('private')
  expect(body.model.enumLabels?.[language]).not.toHaveProperty('section_private')
})

it.each(['en', 'cs'])('C7 untranslated form section caption stays absent from the %s dictionary', async language => {
  await start(sectionCaptionFixture())
  const body = await contract('viewer')
  expect(body.model.entities.specimens.sections?.map(section => section.label)).toContain('section_untranslated')
  expect(body.model.enumLabels?.[language]).not.toHaveProperty('section_untranslated')
})

it.each(['en', 'cs'])('C7 unreadable entity with create access excludes form section captions from the %s dictionary', async language => {
  const config = sectionCaptionFixture()
  config.permissions!.viewer.specimens = ['create']
  await start(config)
  const body = await contract('viewer')
  expect(body.model.entities.specimens).toBeDefined()
  expect(body.model.entities.specimens.sections).toBeUndefined()
  expect(body.model.enumLabels?.[language] ?? {}).not.toHaveProperty('section_main')
})
