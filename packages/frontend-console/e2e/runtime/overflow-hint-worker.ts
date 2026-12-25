import '@workbasehq/plugins/local-auth/better-auth-als-preseed'
import { createApp, type RuntimeEnv } from '@workbasehq/core'
import { overflowHintConfig } from './overflow-hint-config'
const apps = new Map<string, ReturnType<typeof createApp>>()
export default { fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
  const variant = request.headers.get('X-Organization-Id') === 'overflow-wide' || new URL(request.url).pathname.startsWith('/o/overflow-wide/') ? 'wide' : 'narrow'
  let app = apps.get(variant)
  if (!app) { app = createApp(overflowHintConfig(variant), env); apps.set(variant, app) }
  return app.fetch(request, env, ctx)
} }
