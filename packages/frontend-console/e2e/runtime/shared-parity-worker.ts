import '@workbasehq/plugins/local-auth/better-auth-als-preseed'
import { createApp, type RuntimeEnv } from '@workbasehq/core'
import type { WorkbasePlugin } from '@workbasehq/core/kernel/plugin'
import { listV2Config } from './list-v2-config'
// The list-v2 fixture plus one dashboard page, so every compared page kind exists.
const dashboard: WorkbasePlugin = { name: 'parity-dashboard', version: '1.0.0', requires: { console: '^1' }, contributes: { console: {
  pages: [{ id: 'parity.summary', path: '/summary', label: 'Summary', widgets: [{ id: 'count', label: 'Workers', kind: 'stat', query: { entity: 'worker' }, aggregate: { fn: 'count' } }] }],
  navigation: [{ id: 'parity.summary', placement: 'sidebar', page: 'parity.summary', label: 'Summary' }],
} } }
let app: ReturnType<typeof createApp> | undefined
export default { fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
  app ??= createApp({ ...listV2Config, plugins: [...listV2Config.plugins!, dashboard] }, env)
  return app.fetch(request, env, ctx)
} }
