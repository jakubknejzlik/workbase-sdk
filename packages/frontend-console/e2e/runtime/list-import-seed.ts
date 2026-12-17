import './list-v2-seed'
import { getPlatformProxy } from 'wrangler'
import { resolve } from 'node:path'
import { sha256 } from '../../../core/src/crypto'
const [configPath, persist] = process.argv.slice(2)
const proxy = await getPlatformProxy<any>({ configPath, remoteBindings: false, persist: { path: resolve(persist, 'v3') } })
try {
  await proxy.env.DB.exec("INSERT INTO organizations VALUES ('org-b','Synthetic scope B'); INSERT INTO memberships VALUES ('admin','org-b','admin')")
  await proxy.env.DB.batch([
    proxy.env.DB.prepare("INSERT INTO users (id,organization_id,email,name,role,created_at,updated_at) VALUES ('member','org-a','member@example.test','Member','member','2026-01-15T10:00:00.000Z','2026-01-15T10:00:00.000Z')"),
    proxy.env.DB.prepare(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ('member','Member','member@example.test',1,'2026-01-15T10:00:00.000Z','2026-01-15T10:00:00.000Z')`),
    proxy.env.DB.prepare("INSERT INTO identities VALUES ('member','local','local','member','2026-01-15T10:00:00.000Z')"),
    proxy.env.DB.prepare("INSERT INTO memberships VALUES ('member','org-a','member')"),
    proxy.env.DB.prepare("INSERT INTO sessions VALUES (?,'member','2099-01-01T00:00:00.000Z')").bind(await sha256('list-v2-member-session')),
  ])
  await proxy.env.DB.prepare("INSERT INTO sessions VALUES (?,'admin','2099-01-01T00:00:00.000Z')").bind(await sha256('list-v2-logout-session')).run()
  for (const language of ['en', 'cs']) for (const width of [390, 900, 1280, 1440]) await proxy.env.DB.prepare("INSERT INTO worker (id,organization_id,name,created_at,updated_at) VALUES (?,'org-a',?,'2026-01-15T10:00:00.000Z','2026-01-15T10:00:00.000Z')").bind(`=c2a-result-${language}-${width}`, `Formula result before ${language}-${width}`).run()
  for (let start = 0; start < 1000; start += 100) await proxy.env.DB.batch(Array.from({ length: 100 }, (_, i) => proxy.env.DB.prepare("INSERT INTO team (id,organization_id,name,created_at,updated_at) VALUES (?,'org-a',?,'2026-01-15T10:00:00.000Z','2026-01-15T10:00:00.000Z')").bind(`c2-base-${start + i}`, `Baseline ${start + i}`)))
} finally { await proxy.dispose() }
