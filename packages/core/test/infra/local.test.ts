import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assignLocalOwner, prepareLocalInstance, readLocalMail, seedStatements, type InstanceSeed } from '../../src/local'
import { defineConfig, bindSchemaLock, defineEntity, accountLink, defineAccess, accessEntities, accessSystemActions } from '../../src/schema'
import { schemaLock } from '../../src/migrations/schema-lock'
import { initialSchema } from '../../src/migrations/schema'
import { KernelRegistry, kernelFor } from '../../src/kernel/registry'
import { sha256 } from '../../src/crypto'
import { createIdentity } from '../../../plugins/identity/src'
import { createMembers } from '../../../plugins/members/src'
import { createOrganizations } from '../../../plugins/organizations/src'
import { permissions } from '../../../plugins/permissions/src'
import { mailOutbox } from '../../../plugins/mail-outbox/src'
import { audit } from '../../../plugins/audit/src'
import { consoleUI } from '../../../plugins/console/src'
import { createLocalAuth } from '../../../plugins/local-auth/src'
import seed from '../../../mcp/templates/standalone/seed'
import { invitationMailbox } from '../helpers/invitation-mailbox'
import type { RuntimeEnv } from '../../src/types'

const roles = ['admin', 'staff']
const input = (() => {
  const config = defineConfig({
    id: 'local_demo', interactive: false, registration: 'open', languages: ['en'], roles, organizationOwnerRole: 'admin',
    plugins: [createIdentity(), permissions({ roles, ownerRole: 'admin' }), createMembers(), createOrganizations({ allowCreate: false }), createLocalAuth(), mailOutbox(), audit(), consoleUI()],
    entities: { worker: defineEntity({ fields: { name: { type: 'text', required: true }, user: accountLink() }, access: Object.fromEntries(roles.map(role => [role, 'deny'])) }) },
    access: defineAccess({
      predicates: {},
      roles: Object.fromEntries(roles.map(role => [role, { system: Object.fromEntries(accessSystemActions.map(action => [action, 'deny'])) }])),
      entities: Object.fromEntries(accessEntities.map(entity => [entity, Object.fromEntries(roles.map(role => [role, 'deny']))])),
    }),
  })
  return bindSchemaLock(config, schemaLock(config))
})()
const migrations = async () => {
  const sql = initialSchema(new KernelRegistry(input).config)
  return [{ filename: '0001_r1.sql', sql, checksum: await sha256(sql) }]
}

const databases: DatabaseSync[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })
function local(servedBy: string | undefined = 'miniflare.db'): RuntimeEnv {
  const sqlite = new DatabaseSync(':memory:'); databases.push(sqlite)
  sqlite.exec('PRAGMA foreign_keys=ON')
  const prepare = (sql: string) => {
    let values: (string | number | null)[] = []
    const execute = () => {
      const statement = sqlite.prepare(sql)
      if (statement.columns().length) return { success: true, results: statement.all(...values), meta: { changes: 0, served_by: servedBy } }
      const { changes } = statement.run(...values)
      return { success: true, results: [], meta: { changes: Number(changes) } }
    }
    const statement = {
      bind(...bindings: typeof values) { values = bindings; return statement },
      execute,
      async all() { return execute() },
      async run() { return execute() },
      async first(column?: string) { const row = execute().results[0] as Record<string, unknown> | undefined; return column ? row?.[column] ?? null : row ?? null },
    }
    return statement
  }
  const DB = { prepare, async batch(statements: ReturnType<typeof prepare>[]) {
    sqlite.exec('BEGIN')
    try { const results = statements.map(statement => statement.execute()); sqlite.exec('COMMIT'); return results }
    catch (error) { sqlite.exec('ROLLBACK'); throw error }
  } } as unknown as D1Database
  return { DB, AUTH_BASE_URL: 'http://127.0.0.1:9290', BETTER_AUTH_SECRET: 'synthetic-local-secret-at-least-32-characters' } as RuntimeEnv
}
const count = (env: RuntimeEnv, table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first('n')
const signedIn = (env: RuntimeEnv, id: string, email: string, verified = 1) =>
  env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,?,?,?)').bind(id, id, email, verified, '2027-01-01', '2027-01-01').run()

describe('local start', () => {
  it('refuses a deployed stage before touching the database', async () => {
    const prepare = vi.fn(() => { throw Error('must not query') }), batch = vi.fn(prepare)
    const DB = { prepare, batch } as unknown as D1Database
    const loopback = 'http://127.0.0.1:9290'
    for (const env of [
      ...['dev', 'test', 'preview', 'staging', 'production'].map(STAGE => ({ STAGE, AUTH_BASE_URL: loopback })),
      { SCHEMA_EXPECTED: '{}', AUTH_BASE_URL: loopback },
      { AUTH_BASE_URL: 'https://app.example.test' }, { AUTH_BASE_URL: 'http://app.example.test' }, {},
    ]) {
      const deployed = { ...env, DB } as RuntimeEnv
      await expect(prepareLocalInstance(deployed, input, [], seed)).rejects.toThrow('local_stage_required')
      await expect(readLocalMail(deployed, 'owner@example.test')).rejects.toThrow('local_stage_required')
      await expect(assignLocalOwner(deployed, input, seed, 'owner@example.test')).rejects.toThrow('local_stage_required')
    }
    expect(prepare).not.toHaveBeenCalled()
    expect(batch).not.toHaveBeenCalled()
  })

  it.each(['v3-prod', ''])('refuses a database served by "%s" despite a loopback URL', async servedBy => {
    const env = local(servedBy), batch = vi.spyOn(env.DB, 'batch'), prepare = vi.spyOn(env.DB, 'prepare')
    await expect(prepareLocalInstance(env, input, await migrations(), seed)).rejects.toThrow('local_database_required')
    await expect(readLocalMail(env, 'owner@example.test')).rejects.toThrow('local_database_required')
    await expect(assignLocalOwner(env, input, seed, 'owner@example.test')).rejects.toThrow('local_database_required')
    expect(batch).not.toHaveBeenCalled()
    expect(prepare.mock.calls).toEqual([['SELECT 1'], ['SELECT 1'], ['SELECT 1']])
  })

  it('migrates and seeds once however often it runs, without identities or memberships', async () => {
    const env = local()
    expect((await prepareLocalInstance(env, input, await migrations(), seed)).applied).toBe(1)
    await env.DB.prepare("UPDATE worker SET name='Renamed' WHERE id='sample_worker_1'").run()
    expect((await prepareLocalInstance(env, input, await migrations(), seed)).applied).toBe(0)
    // Members adds its reserved `instance` row; the seed adds exactly one organization beside it.
    for (const table of ['organizations', 'organization_scopes']) expect(await count(env, table)).toBe(2)
    expect(await count(env, 'worker')).toBe(seed.records.length)
    expect(await env.DB.prepare("SELECT name FROM worker WHERE id='sample_worker_1'").first('name')).toBe('Renamed')
    for (const table of ['"user"', 'memberships']) expect(await count(env, table)).toBe(0)
  })

  it.each([['with the trigger', false], ['without the trigger', true]] as const)('seeds one scope row for the sample organization %s', async (_label, drop) => {
    const env = local()
    await prepareLocalInstance(env, input, await migrations(), seed)
    if (drop) await env.DB.prepare('DROP TRIGGER organization_scope_created').run()
    const other = { organization: { id: 'other_organization', name: 'Other organization' }, records: [] }
    for (const _ of [1, 2]) await prepareLocalInstance(env, input, await migrations(), other)
    expect(await env.DB.prepare("SELECT count(*) AS n FROM organization_scopes WHERE scope_id='other_organization'").first('n')).toBe(1)
  })

  it('rejects seed records that do not match the Instance', () => {
    const config = new KernelRegistry(input).config
    const records: InstanceSeed['records'] = [{ entity: 'missing', id: 'a', values: {} }, { entity: 'worker', id: 'a', values: { missing: 'x' } }]
    for (const record of records) {
      expect(() => seedStatements(config, { ...seed, records: [record] })).toThrow('invalid_seed_record')
    }
  })

  it('makes only the first signed-in person the owner of the sample organization', async () => {
    const env = local()
    await prepareLocalInstance(env, input, await migrations(), seed)
    await expect(assignLocalOwner(env, input, seed, 'owner@example.test')).rejects.toThrow('owner_sign_in_required')
    await signedIn(env, 'unverified', 'unverified@example.test', 0)
    await expect(assignLocalOwner(env, input, seed, 'unverified@example.test')).rejects.toThrow('owner_sign_in_required')
    await signedIn(env, 'first', 'owner@example.test')
    await signedIn(env, 'second', 'second@example.test')
    const expected = { organization_id: 'sample_organization', user_id: 'first', role: 'admin' }
    expect(await assignLocalOwner(env, input, seed, 'Owner@example.test')).toEqual({ ...expected, replayed: false })
    expect(await assignLocalOwner(env, input, seed, 'owner@example.test')).toEqual({ ...expected, replayed: true })
    await expect(assignLocalOwner(env, input, seed, 'second@example.test')).rejects.toThrow('sample_owner_exists')
    expect(await count(env, 'memberships')).toBe(1)
  })

  it('reads only the named recipient from the local outbox', async () => {
    const env = local()
    await prepareLocalInstance(env, input, await migrations(), seed)
    for (const recipient of ['owner@example.test', 'other@example.test']) await env.DB.prepare('INSERT INTO email_outbox (id,recipient,subject,body,created_at) VALUES (?,?,?,?,?)')
      .bind(recipient, recipient, 'Workbase sign-in', 'http://127.0.0.1:9290/auth/magic-link/verify', '2027-01-01').run()
    expect((await readLocalMail(env, 'owner@example.test')).messages).toMatchObject([{ recipient: 'owner@example.test' }])
    expect((await readLocalMail(env, 'nobody@example.test')).messages).toEqual([])
  })

  it('adds the delivered accept link to a pending invitation and leaves sign-in messages unchanged', async () => {
    const mailbox = invitationMailbox()
    const env = { ...local(), ...mailbox.delivery } as RuntimeEnv
    await prepareLocalInstance(env, input, await migrations(), seed)
    const config = new KernelRegistry(input, {}, env).config
    const recipient = 'second@example.test', selector = 'a'.repeat(64), expires = new Date(Date.now() + 86_400_000).toISOString()
    await env.DB.prepare('INSERT INTO email_outbox (id,recipient,subject,body,created_at) VALUES (?,?,?,?,?)')
      .bind('sign_in', recipient, 'Workbase sign-in', 'http://127.0.0.1:9290/auth/magic-link/verify', '2027-01-01').run()
    const signInOnly = (await readLocalMail(env, recipient)).messages
    await env.DB.prepare('INSERT INTO users (id,organization_id,email,name,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').bind('inviter', seed.organization.id, 'owner@example.test', 'Sample Owner', 'admin', '2027-01-01', '2027-01-01').run()
    const mail = await kernelFor(config).invitationMail.prepare(env, config, 'invite_message', seed.organization.id, recipient, selector,
      { inviterId: 'inviter', role: 'staff', expiresAt: expires, kind: 'invite' })
    const intent = mail.intent(expires)
    await env.DB.batch([
      env.DB.prepare('INSERT INTO invitations (id,organization_id,email,role,token_hash,delivery_token_hash,expires_at,inviter_id,created_at,delivery_outbox_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind('invitation', seed.organization.id, recipient, 'staff', await sha256('b'.repeat(64)), await sha256(selector), expires, 'inviter', new Date().toISOString(), 'invite_message'),
      env.DB.prepare(intent.sql).bind(...intent.bindings ?? []),
    ])
    await mail.deliver()
    const { messages } = await readLocalMail(env, recipient, input)
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({ id: 'invite_message', accept_url: mailbox.acceptUrl().href })
    expect(messages[1]).toStrictEqual(signInOnly[0])
    // A message written for another origin gets no link and hides nothing.
    const moved = await readLocalMail({ ...env, AUTH_BASE_URL: 'http://localhost:9290' }, recipient, input)
    expect(moved.messages).toHaveLength(2)
    expect(moved.messages[0]).not.toHaveProperty('accept_url')
    await env.DB.prepare("UPDATE invitations SET revoked_at=? WHERE id='invitation'").bind(new Date().toISOString()).run()
    expect((await readLocalMail(env, recipient, input)).messages[0]).not.toHaveProperty('accept_url')
  })
})
