import { getPlatformProxy } from 'wrangler'
import { resolve } from 'node:path'
import { detailRelationBudgetConfig as config, lookupNames } from './detail-relation-budget-config'
import { initialSchema } from '../../../core/src/migrations/schema'
import { KernelRegistry } from '../../../core/src/kernel/registry'
import { sha256 } from '../../../core/src/crypto'

const [configPath, persist] = process.argv.slice(2)
const proxy = await getPlatformProxy<any>({ configPath, remoteBindings: false, persist: { path: resolve(persist, 'v3') } })
try {
  await proxy.env.DB.exec(initialSchema(config).replaceAll('\n', ' '))
  await new KernelRegistry(config).applyMigrations(proxy.env.DB)
  await proxy.env.DB.exec("INSERT INTO organizations VALUES ('org-a','Neutral organization')")
  const now = '2026-11-15T08:30:00.000Z'
  for (const role of ['owner', 'viewer']) {
    await proxy.env.DB.prepare('INSERT INTO users VALUES (?,?,?,?,?)').bind(role, `${role}@example.test`, '', '', now).run()
    await proxy.env.DB.prepare('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES (?,?,?,1,?,?)').bind(role, `${role} Example`, `${role}@example.test`, now, now).run()
    await proxy.env.DB.prepare('INSERT INTO identity_profiles (user_id,first_name,last_name,updated_at) VALUES (?,?,?,?)').bind(role, role, 'Example', now).run()
    await proxy.env.DB.prepare('INSERT INTO memberships VALUES (?,?,?)').bind(role, 'org-a', role).run()
    await proxy.env.DB.prepare('INSERT INTO sessions VALUES (?,?,?)').bind(await sha256(`w29-${role}-session`), role, new Date(Date.now() + 3600000).toISOString()).run()
  }
  await proxy.env.DB.prepare("INSERT INTO groups (id,organization_id,name,created_at,updated_at) VALUES ('group-a','org-a','Hidden group',?,?)").bind(now, now).run()
  for (const [index, name] of lookupNames.entries()) {
    await proxy.env.DB.prepare(`INSERT INTO ${name} (id,organization_id,name,group_id,created_at,updated_at) VALUES (?,'org-a',?,'group-a',?,?)`).bind(`${name}-a`, `Related name ${index}`, now, now).run()
  }
  const columns = lookupNames.map(name => `${name}_id`)
  await proxy.env.DB.prepare(`INSERT INTO jobs (id,organization_id,title,${columns.join(',')},created_at,updated_at) VALUES ('job-a','org-a','Job A',${columns.map(() => '?').join(',')},?,?)`)
    .bind(...lookupNames.map(name => `${name}-a`), now, now).run()
  await proxy.env.DB.prepare("INSERT INTO specimens (id,organization_id,name,quantity,created_at,updated_at) VALUES ('specimen-a','org-a','Specimen',1,?,?)").bind(now, now).run()
} finally { await proxy.dispose() }
