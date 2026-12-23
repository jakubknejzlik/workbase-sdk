import './detail-information-seed'
import { getPlatformProxy } from 'wrangler'
import { resolve } from 'node:path'
import { config } from './form-presentation-worker'
import { createEntity } from '../../../core/src/migrations/schema'

const [configPath, persist] = process.argv.slice(2)
const proxy = await getPlatformProxy<any>({ configPath, remoteBindings: false, persist: { path: resolve(persist, 'v3') } })
try {
  await proxy.env.DB.exec(createEntity('long_records', config.entities.long_records).replaceAll('\n', ' '))
  const now = '2026-11-15T08:30:00.000Z'
  await proxy.env.DB.prepare("INSERT INTO long_records (id,organization_id,name,entry_1,created_at,updated_at) VALUES ('long-record','org-a','Synthetic long record','Synthetic registration detail',?,?)").bind(now, now).run()
} finally { await proxy.dispose() }
