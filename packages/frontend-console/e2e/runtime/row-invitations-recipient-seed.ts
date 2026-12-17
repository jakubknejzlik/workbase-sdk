// Additive fixture: execute the original seed unchanged, including member/org-a.
import './row-invitations-seed'
import { getPlatformProxy } from 'wrangler'
import { resolve } from 'node:path'
import { sha256 } from '../../../core/src/crypto'
const [configPath, persist] = process.argv.slice(2)
const proxy = await getPlatformProxy<any>({ configPath, remoteBindings: false, persist: { path: resolve(persist, 'v3') } })
try {
  const now = new Date().toISOString()
  await proxy.env.DB.batch([
    proxy.env.DB.prepare("INSERT INTO users (id,organization_id,email,name,created_at,updated_at) VALUES ('new-recipient','org-a','new-recipient@example.test','New Recipient',?,?)").bind(now, now),
    proxy.env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (\'new-recipient\',\'New Recipient\',\'new-recipient@example.test\',1,?,?)').bind(now, now),
    proxy.env.DB.prepare("INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES ('new-recipient','New','Recipient',?)").bind(now),
    proxy.env.DB.prepare("INSERT INTO identities VALUES ('new-recipient','local','local','new-recipient',?)").bind(now),
    proxy.env.DB.prepare("INSERT INTO sessions VALUES (?,'new-recipient',?)").bind(await sha256('row-new-recipient-session'), new Date(Date.now() + 3600000).toISOString()),
  ])
  // users.organization_id is account placement, never membership authority.
  const membership = await proxy.env.DB.prepare("SELECT 1 FROM memberships WHERE user_id='new-recipient'").first()
  if (membership) throw new Error('STOP: recipient fixture unexpectedly has membership')
  // Deliberately no memberships insert: joining is proved by browser acceptance.
} finally { await proxy.dispose() }
