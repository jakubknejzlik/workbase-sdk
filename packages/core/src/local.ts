/** Local development only: database preparation, sample data, mailbox and first owner.
 * Used by Instance scripts against a local D1. Never import this from the application Worker. */
import { accountProvisioning } from './account-provisioning'
import { entityRuleAssertion } from './entity-rules'
import { validateRole } from './organization-permissions'
import { organizationRule } from './organization-rules'
import { membershipExecutor } from './organizations'
import { scopeOperations } from './scope-operations'
import { migrateInstance } from './infra/instance-migrations'
import { literal, quote } from './migrations/schema'
import { splitStatements } from './kernel/migrations'
import { KernelRegistry, kernelFor } from './kernel/registry'
import type { Migration } from './infra/d1-migrations'
import type { InstanceConfig, InstanceInput } from './config'
import type { RuntimeEnv, Scope } from './types'

/** Synthetic sample data authored by the Instance. IDs are stable, so seeding again adds nothing. */
export interface InstanceSeed {
  organization: { id: string; name: string }
  records: { entity: string; id: string; values: Record<string, string | number | boolean | null> }[]
}

const loopback = ['localhost', '127.0.0.1', '[::1]']

/** Every local command calls this before it touches the database. */
export function assertLocalStage(env: Pick<RuntimeEnv, 'STAGE' | 'SCHEMA_EXPECTED' | 'AUTH_BASE_URL'>): void {
  const url = env.AUTH_BASE_URL && URL.canParse(env.AUTH_BASE_URL) ? new URL(env.AUTH_BASE_URL) : undefined
  // A deployment always binds STAGE and SCHEMA_EXPECTED and serves a non-loopback HTTPS origin.
  if ((env.STAGE && env.STAGE !== 'local') || env.SCHEMA_EXPECTED || url?.protocol !== 'http:' || !loopback.includes(url.hostname)) {
    throw new Error('local_stage_required: this command runs only against a local database with a loopback AUTH_BASE_URL')
  }
}

/** The stage and URL describe the caller, not the binding: a remote binding can be passed with a loopback URL.
 * The local D1 simulator names itself in the result metadata; anything else is refused. This guards against a
 * misconfigured command, not against a caller that forges the binding: such a caller can already query the database. */
async function assertLocalDatabase(env: RuntimeEnv): Promise<void> {
  assertLocalStage(env)
  const { meta } = await env.DB.prepare('SELECT 1').all()
  if (meta?.served_by !== 'miniflare.db') throw new Error('local_database_required: this command runs only against the local D1 simulator, not a remote binding')
}

/** Plain SQL with literal values, so any D1 transport can apply the same seed. */
export function seedStatements(config: InstanceConfig, seed: InstanceSeed): string[] {
  const now = literal(new Date().toISOString())
  const { id, name } = seed.organization
  // The scope table belongs to the Organizations plugin and may not exist.
  const scope = kernelFor(config).providers.has('organizations')
    ? [`INSERT INTO organization_scopes (scope_id) SELECT ${literal(id)} WHERE NOT EXISTS (SELECT 1 FROM organization_scopes WHERE scope_id=${literal(id)})`] : []
  return [
    `INSERT INTO organizations (id,name) SELECT ${literal(id)},${literal(name)} WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE id=${literal(id)})`,
    ...scope,
    ...seed.records.map(record => {
      const entity = config.entities[record.entity]
      if (!entity || Object.keys(record.values).some(field => !Object.hasOwn(entity.fields, field))) throw new Error(`invalid_seed_record: ${record.entity}/${record.id}`)
      const fields = Object.keys(record.values)
      return `INSERT INTO ${quote(record.entity)} (${['id', 'organization_id', 'created_at', 'updated_at', ...fields.map(quote)].join(',')}) SELECT ${[literal(record.id), literal(id), now, now, ...fields.map(field => literal(record.values[field]))].join(',')} WHERE NOT EXISTS (SELECT 1 FROM ${quote(record.entity)} WHERE id=${literal(record.id)})`
    }),
    // Last, so one broken record refuses the whole batch.
    ...seed.records.flatMap(record => {
      const assertion = entityRuleAssertion(config, record.entity)
      return assertion ? [`${assertion.before}(id=${literal(record.id)})${assertion.after}`] : []
    }),
  ]
}

/** Applies SDK, plugin and Instance migrations, then the Instance seed. Safe to repeat. */
export async function prepareLocalInstance(env: RuntimeEnv, input: InstanceInput, migrations: readonly Migration[], seed: InstanceSeed) {
  await assertLocalDatabase(env)
  const kernel = new KernelRegistry(input)
  if (!kernel.providers.has('organizations')) throw new Error('local_seed_requires_organizations')
  const applied = await migrateInstance(sql => env.DB.batch(splitStatements(sql).map(statement => env.DB.prepare(statement))) as never, migrations, kernel)
  await env.DB.batch(seedStatements(kernel.config, seed).map(statement => env.DB.prepare(statement)))
  return applied
}

/** Same message shape as the deployed dev/test mailbox, read directly from the local outbox.
 * With the Instance configuration, a pending invitation message also carries its `accept_url`. */
export async function readLocalMail(env: RuntimeEnv, recipient: string, input?: InstanceInput) {
  await assertLocalDatabase(env)
  const { results } = await env.DB.prepare(`SELECT id,recipient,subject,body,created_at,expires_at FROM email_outbox
    WHERE recipient=? ORDER BY created_at DESC,rowid DESC LIMIT 20`).bind(recipient).all()
  const kernel = input ? new KernelRegistry(input, {}, env) : undefined
  const invitations = kernel?.providers.has('members') ? kernel.invitationMail : undefined
  if (!invitations?.pendingLink) return { messages: results }
  const messages = []
  for (const message of results) {
    const link = await invitations.pendingLink(env, String(message.id), String(message.body))
    messages.push(link ? { ...message, accept_url: link } : message)
  }
  return { messages }
}

/** Gives the sample organization its first owner. The person must already have signed in. */
export async function assignLocalOwner(env: RuntimeEnv, input: InstanceInput, seed: InstanceSeed, email: string) {
  await assertLocalDatabase(env)
  const config = new KernelRegistry(input, {}, env).config
  const organizationId = seed.organization.id
  const role = validateRole(config, config.organizationOwnerRole)
  const owner = await env.DB.prepare('SELECT id,email FROM "user" WHERE lower(email)=? AND "emailVerified"=1')
    .bind(email.toLowerCase()).first<{ id: string; email: string }>()
  if (!owner) throw new Error('owner_sign_in_required: sign in with this address first')
  if (!await env.DB.prepare('SELECT 1 FROM organizations WHERE id=?').bind(organizationId).first()) throw new Error('local_seed_missing: run the local setup first')
  const current = await env.DB.prepare('SELECT user_id FROM memberships WHERE organization_id=? AND role=?').bind(organizationId, role).all<{ user_id: string }>()
  const result = { organization_id: organizationId, user_id: owner.id, role }
  if (current.results.some(row => row.user_id === owner.id)) return { ...result, replayed: true }
  if (current.results.length) throw new Error('sample_owner_exists: invite further members from the console')
  const scope: Scope = { actor: { type: 'service', id: 'local-owner' }, organizationId, role: '', correlationId: crypto.randomUUID() }
  scopeOperations.set(scope, { operations: ['organizations/provision'] })
  const account = await accountProvisioning(env, config, owner, organizationId, role, new Date().toISOString())
  await membershipExecutor(config, env)(scope, 'organizations/provision', 'organizations.provision', {
    rules: [organizationRule('local_owner', ...account, {
      sql: 'INSERT INTO memberships (user_id,organization_id,role) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE organization_id=? AND role=?)',
      bindings: [owner.id, organizationId, role, organizationId, role],
    })], event: { operation: 'membership.bootstrapped', entity: 'memberships', entityId: owner.id }, result: { status: 201, body: result },
  })
  return { ...result, replayed: false }
}
