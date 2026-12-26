// Separate tenants make both data variants deterministic without changing product layout.
import { overflowHintConfig } from './overflow-hint-config'
import { initialSchema } from '../../../core/src/migrations/schema'
import { KernelRegistry } from '../../../core/src/kernel/registry'
import { sha256 } from '../../../core/src/crypto'
import { getPlatformProxy } from 'wrangler'
import { resolve } from 'node:path'
import { KvAuditSink } from '../../../plugins/audit/src/sink'

const [configPath, persist] = process.argv.slice(2)
const proxy = await getPlatformProxy<any>({ configPath, remoteBindings: false, persist: { path: resolve(persist, 'v3') } })
try {
  const now = '2026-12-25T10:00:00.000Z'
  const config = overflowHintConfig('wide')
  await proxy.env.DB.exec(initialSchema(config).replaceAll('\n', ' '))
  await new KernelRegistry(config).applyMigrations(proxy.env.DB)
  await proxy.env.DB.prepare('INSERT INTO users VALUES (?,?,?,?,?)').bind('owner', 'x@example.test', '', '', now).run()
  await proxy.env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind('owner', 'x', 'x@example.test', now, now).run()
  await proxy.env.DB.prepare('INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES (?,?,?,?)').bind('owner', 'x', 'x', now).run()
  await proxy.env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256('w29-owner-session'), 'owner', new Date(Date.now() + 3600000).toISOString()).run()
  for (const variant of ['narrow', 'wide']) {
    const org = `overflow-${variant}`
    const text = variant === 'wide' ? 'Ž'.repeat(400) : 'x'
    const user = `hint-${variant}`
    const email = variant === 'wide' ? `${'w'.repeat(64)}@${'w'.repeat(63)}.test` : 'y@example.test'
    await proxy.env.DB.prepare('INSERT INTO organizations VALUES (?,?)').bind(org, variant).run()
    await proxy.env.DB.prepare('INSERT INTO memberships VALUES (?,?,?)').bind('owner', org, 'owner').run()
    await proxy.env.DB.prepare('INSERT INTO users VALUES (?,?,?,?,?)').bind(user, email, '', '', now).run()
    await proxy.env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind(user, text, email, now, now).run()
    await proxy.env.DB.prepare('INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES (?,?,?,?)').bind(user, text.slice(0, 200), 'x', now).run()
    if (variant === 'wide') await proxy.env.DB.prepare('INSERT INTO memberships VALUES (?,?,?)').bind(user, org, 'viewer').run()
    await proxy.env.DB.prepare('INSERT INTO specimens (id,organization_id,name,quantity,created_at,updated_at) VALUES (?,?,?,?,?,?)').bind(`hint-${variant}`, org, text, 1, now, now).run()
    for (let index = 1; index <= 7; index++) await proxy.env.DB.prepare(`UPDATE specimens SET sample${index}=? WHERE organization_id=?`).bind(text, org).run()
    await new KvAuditSink(proxy.env.AUDIT_KV).insert({ event_id: `hint-${variant}`, instance_id: 'acme_neutral', organization_id: org, actor: { type: 'user', id: user }, operation: variant === 'wide' ? text : 'specimens.created', entity: 'specimens', entity_id: `hint-${variant}`, occurred_at: now, correlation_id: `hint-${variant}`, schema_version: 1, changes: { name: { before: null, after: text } } })
  }
} finally { await proxy.dispose() }
