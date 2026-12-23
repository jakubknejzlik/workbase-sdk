// A fresh runtime used only by the appended multi-page acceptance suite.
// The original seed completes in its own unchanged module before this extension.
import './list-v2-seed'
import { getPlatformProxy } from 'wrangler'
import { resolve } from 'node:path'
import { seedTime } from './list-v2-data'
const [configPath, persist] = process.argv.slice(2)
const proxy = await getPlatformProxy<any>({ configPath, remoteBindings: false, persist: { path: resolve(persist, 'v3') } })
try {
  for (const count of [100, 101, 205]) {
    for (let n = 1; n <= count; n++) {
      const suffix = String(n).padStart(3, '0')
      await proxy.env.DB.prepare("INSERT INTO worker (id,organization_id,name,code,status,team_id,amount,due_on,approved,description,user,created_at,updated_at) VALUES (?,'org-a',?,?,'active','north',?,'2026-02-15T12:00:00.000Z',1,?,NULL,?,?)")
        .bind(`multi-${count}-${suffix}`, `Page${count} Worker ${suffix}`, `P${count}-${suffix}`, n * 10, `Export boundary ${count}, row ${n}: žluťoučký kůň`, seedTime, seedTime).run()
    }
  }
} finally { await proxy.dispose() }
