import { env } from 'cloudflare:workers'
import { beforeEach, expect, it, vi } from 'vitest'
import { completeInvitationProfiles, runtime, setup } from '@workbasehq/test-support/helpers'
import { createClient, diff, type EntityMeta } from '../../plugins/console/ui/src/client'
import { createApp } from '../src/app'
import { defineInstance } from '../src/config'
import sample from './fixtures/sample/config'
const roles = ['owner', 'dispatcher', 'viewer']
const input = { ...sample, account: { entity: 'users' }, entities: { ...sample.entities,
  users: { fields: { name: { type: 'string' }, role: { type: 'enum', values: roles } } },
  probe: { displayField: 'name', fields: { name: { type: 'string', required: true }, extra: { type: 'string' }, status: { type: 'enum', values: ['open', ' closed '] }, locked: { type: 'string', readOnly: true }, user: { type: 'ref', entity: 'users', userLink: true } }, relations: { account: { field: 'user', entity: 'users' } } },
}, permissions: Object.fromEntries(roles.map(role => [role, { ...sample.permissions[role], users: ['read'], probe: ['read', 'create', 'update'] }])),
policies: { ...sample.policies, users: { owner: 'all', dispatcher: 'all', viewer: 'all' }, probe: { owner: 'all', dispatcher: 'all', viewer: 'all' } } } satisfies Parameters<typeof defineInstance>[0]
const config = defineInstance(input)
const meta: EntityMeta = { displayField: 'name', fields: Object.fromEntries(Object.entries(config.entities.probe.fields).map(([key, f]) => [key, { type: f.type, required: f.required, readOnly: !!f.readOnly, computed: !!f.computed, userLink: !!f.userLink }])) }
let app: ReturnType<typeof createApp>, cookie: string
const signal = () => new AbortController().signal
function client() {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
    return app.request('http://localhost' + url, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), Cookie: cookie, Origin: 'http://localhost', 'Sec-Fetch-Site': 'same-origin' } })
  })
  return { api: createClient({ baseURL: '', orgId: 'org-a', actorId: 'owner-a', fetch }), fetch }
}
/** A fresh instance with its owner signed in through the session cookie. */
async function start(instance: typeof config) {
  app = await setup(instance, async db => {
    await db.prepare("INSERT INTO organizations VALUES ('org-a','A'),('org-b','B')").run()
    await db.batch([
      db.prepare("INSERT INTO users (id,organization_id,name,email,role,created_at,updated_at) VALUES ('owner-a','org-a','Owner','owner.a@example.test','owner','now','now')"),
      db.prepare(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ('owner-a','Owner','owner.a@example.test',1,'now','now')`),
      db.prepare("INSERT INTO memberships VALUES ('owner-a','org-a','owner')"),
    ])
  })
  await completeInvitationProfiles()
  await app.request('http://localhost/auth/sign-in/magic-link', { method: 'POST', headers: { Origin: 'http://localhost', 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner.a@example.test', callbackURL: '/me' }) })
  const url = await env.DB.prepare("SELECT body FROM email_outbox WHERE recipient='owner.a@example.test' ORDER BY rowid DESC LIMIT 1").first<string>('body')
  const signed = await app.request(url!)
  cookie = signed.headers.getSetCookie().find(value => value.startsWith('__Host-workbase.session='))!.split(';')[0]
}
beforeEach(() => start(config))
it('native D1: optional null clears, omitted retains, fresh Worker/client reads persisted create/edit', async () => {
  const { api, fetch } = client(), layout = ['name', 'extra', 'user', 'locked']
  const created = await api.create('probe', diff(meta, layout, {}, { name: ' A ', extra: 'set', user: 'forged', locked: 'forged' }), 'draft-1', signal())
  expect(await api.create('probe', { name: 'A', extra: 'set' }, 'draft-1', signal())).toEqual(created)
  const edited = await api.update('probe', created.id, created.version, { name: 'B' }, signal())
  expect(edited.extra).toBe('set')
  const cleared = await api.update('probe', created.id, edited.version, diff(meta, layout, edited, { ...edited, extra: '' }), signal())
  expect(cleared.extra).toBeNull()
  expect(fetch.mock.calls.filter(([, init]) => init.method !== 'GET').every(([, init]) => !Object.hasOwn(JSON.parse(String(init.body)), 'user'))).toBe(true)
  app = createApp(config, runtime())
  expect(await client().api.one('probe', { id: created.id }, signal())).toMatchObject({ name: 'B', extra: null, version: 3 })
  expect(await env.DB.prepare('SELECT extra FROM probe WHERE id=?').bind(created.id).first('extra')).toBeNull()
})
it('native D1: empty name issues have paths/codes only; forged userLink/readOnly/unknown rejected', async () => {
  const { api } = client(), created = await api.create('probe', { name: 'A' }, 'draft-2', signal())
  const failure = await api.update('probe', created.id, 1, { name: '' }, signal()).catch(e => e)
  expect(failure).toMatchObject({ status: 400, code: 'validation_error', issues: [{ path: ['name'], code: 'too_small' }] })
  expect(Object.keys(failure.issues[0]).sort()).toEqual(['code', 'path'])
  for (const body of [{ user: 'owner-a' }, { locked: 'forged' }, { unknown: 'forged' }]) await expect(api.update('probe', created.id, 1, body, signal())).rejects.toMatchObject({ status: 400 })
})
it('native D1: editing name leaves an unchanged padded enum literal intact', async () => {
  const { api, fetch } = client()
  const initial = await api.create('probe', { name: 'Original', status: ' closed ' }, 'padded-enum', signal())
  expect(initial.status).toBe(' closed ')
  const edited = await api.update('probe', initial.id, initial.version, diff(meta, ['name', 'status'], initial, { ...initial, name: 'Changed' }), signal())
  expect(edited).toMatchObject({ name: 'Changed', status: ' closed ', version: 2 })
  expect(JSON.parse(String(fetch.mock.calls.at(-1)![1].body))).toEqual({ name: 'Changed' })
  app = createApp(config, runtime())
  expect(await client().api.one('probe', { id: initial.id }, signal())).toMatchObject({ name: 'Changed', status: ' closed ', version: 2 })
  expect(await env.DB.prepare('SELECT status FROM probe WHERE id=?').bind(initial.id).first('status')).toBe(' closed ')
})
it('native D1: stale version refreshes detail and retains draft, explicit reload then resave sends only changed keys', async () => {
  const first = client(), second = client(), initial = await first.api.create('probe', { name: 'A', extra: 'set' }, 'draft-3', signal())
  await second.api.update('probe', initial.id, 1, { name: 'Other' }, signal())
  const draft = { ...initial, name: 'Mine' }
  await expect(first.api.update('probe', initial.id, 1, diff(meta, ['name', 'extra'], initial, draft), signal())).rejects.toMatchObject({ status: 409, code: 'version_conflict' })
  expect(draft.name).toBe('Mine'); expect(await first.api.one('probe', { id: initial.id }, signal())).toMatchObject({ name: 'Other', version: 2 })
  expect(first.fetch.mock.calls.filter(([, init]) => init.method === 'GET')).toHaveLength(1)
  first.api.invalidate()
  const reloaded = await first.api.one('probe', { id: initial.id }, signal())
  await first.api.update('probe', initial.id, reloaded.version, diff(meta, ['name', 'extra'], reloaded, { ...reloaded, name: 'Mine' }), signal())
  expect(JSON.parse(String(first.fetch.mock.calls.at(-1)![1].body))).toEqual({ name: 'Mine' })
})
it('native D1: search and sort traverse bounded opaque forward pages and reset on change', async () => {
  await env.DB.batch(Array.from({ length: 56 }, (_, n) => env.DB.prepare("INSERT INTO probe (id,organization_id,name,created_at,updated_at) VALUES (?,'org-a',?,'now','now')").bind(`p${n}`, `${n < 53 ? 'Match' : 'Other'} ${String(n).padStart(2, '0')}`)))
  const { api, fetch } = client(), list = api.list('probe', meta), rows = []
  let page = await list.load({ search: 'Match', sort: 'name', dir: 'desc' }, signal())
  rows.push(...page.data)
  while (page.next_cursor) { page = await list.more(signal()); rows.push(...page.data) }
  expect(rows).toHaveLength(53); expect(rows.map(row => row.name)).toEqual([...rows.map(row => row.name)].sort().reverse())
  expect((await list.load({ search: 'Other', sort: 'name', dir: 'asc' }, signal())).data.map(row => row.name)).toEqual(['Other 53', 'Other 54', 'Other 55'])
  expect(fetch.mock.calls.every(([, init]) => JSON.parse(String(init.body)).limit === 25)).toBe(true)
  expect(JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).cursor).toBeUndefined()
})
const all = <T,>(value: (name: string) => T, names: string[]) => Object.fromEntries(names.map(name => [name, value(name)]))
const targets = ['alpha', 'beta', 'gamma', 'delta'], parts = ['a', 'b', 'c', 'd']
it('native D1: labels are batched within the exists and relations budgets, without a request per row', async () => {
  // Nine references on the root leave no room for a target with eight of its own.
  const wide = Array.from({ length: 8 }, (_, i) => 'part_' + i), names = [...targets, ...parts, 'wide', 'leaf', 'hub']
  const ref = (entity: string) => ({ type: 'ref' as const, entity })
  const entity = (fields: Record<string, ReturnType<typeof ref>> = {}) => ({ displayField: 'name', fields: { name: { type: 'string' as const, required: true }, ...fields } })
  const budget = defineInstance({ ...input, entities: { ...input.entities, leaf: entity(),
    ...all(() => entity(), parts), ...all(() => entity(all(ref, parts)), targets),
    wide: entity(all(() => ref('leaf'), wide)),
    hub: entity({ ...all(ref, targets), ...all(() => ref('leaf'), parts.map(part => 'leaf_' + part)), wide: ref('wide') }),
  }, permissions: Object.fromEntries(Object.entries(input.permissions).map(([role, grants]) => [role, { ...grants, ...all(() => ['read'], names) }])),
  policies: { ...input.policies, ...all(() => ({ owner: 'all', dispatcher: 'all', viewer: 'all' }), names) } })
  await start(budget)
  const insert = (table: string, id: string, refs: Record<string, string> = {}) => env.DB.prepare(`INSERT INTO ${table} (id,organization_id,name,created_at,updated_at${Object.keys(refs).map(key => ',' + key).join('')}) VALUES (?,'org-a',?,'now','now'${',?'.repeat(Object.keys(refs).length)})`).bind(id, 'Name ' + id, ...Object.values(refs))
  for (const table of names.filter(name => name !== 'hub')) await insert(table, table + '-1').run()
  const refs = { ...all(name => name + '-1', targets), ...all(() => 'leaf-1', parts.map(part => 'leaf_' + part)), wide: 'wide-1' }
  await env.DB.batch(Array.from({ length: 30 }, (_, n) => insert('hub', 'hub-' + String(n).padStart(2, '0'), refs)))
  const spec = { type: 'ref', required: false, readOnly: false, computed: false, userLink: false, refDisplay: 'name' }
  const fields = Object.keys(refs)
  const hub: EntityMeta = { displayField: 'name', fields: { name: { ...spec, type: 'string' }, ...all(name => ({ ...spec, ref: budget.entities.hub.fields[name].entity! }), fields) } }
  const { api, fetch } = client(), list = api.list('hub', hub, undefined, fields)
  const expectLabels = (row: Record<string, unknown>) => expect(row.__labels).toMatchObject(all(name => ({ status: 'ok', row: { name: `Name ${(refs as Record<string, string>)[name]}` } }), fields))
  const first = await list.load({}, signal())
  expect(first.data).toHaveLength(25); first.data.forEach(expectLabels)
  expect(fetch.mock.calls.length).toBeLessThanOrEqual(2 * fields.length)
  const calls = fetch.mock.calls.length
  const next = await list.more(signal())
  expect(next.data).toHaveLength(5); next.data.forEach(expectLabels)
  expect(fetch.mock.calls.length - calls).toBeLessThanOrEqual(2 * fields.length)
  expectLabels({ __labels: await api.labels('hub', hub, first.data[0], fields, signal()) })
})
