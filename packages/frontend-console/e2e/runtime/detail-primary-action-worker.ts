import '@workbasehq/plugins/local-auth/better-auth-als-preseed'
import { createApp, defineInstance, type RuntimeEnv } from '@workbasehq/core'
import { detailInformationConfig as base } from './detail-information-config'
let denied = false
// Reuse the existing specimens/check definition, grants, SQL plan and seeded records.
// Local fixture controls affect authorization only; no product control endpoints.
export const config = defineInstance({ ...base,
  ui: { ...base.ui, entities: { ...base.ui?.entities, specimens: { ...base.ui?.entities?.specimens,
    detail: { ...base.ui?.entities?.specimens.detail, primaryAction: { command: 'specimens/check' } },
  } } },
  plugins: [...base.plugins!.map(plugin => plugin.name !== 'neutral-dashboard' ? plugin : { ...plugin,
    commands: plugin.commands?.map(command => command.name !== 'specimens/check' ? command : { ...command, ui: { ...command.ui, replacesCrud: 'update', label: { en: 'Check sample', cs: 'Ověřit vzorek' } } }),
  }), { name: 'c8-local-revoke', version: '1', commandGuard: command => denied && command.name === 'specimens/check' ? { allow: false as const, code: 'permission_denied' } : { allow: true as const } }],
})
let app: ReturnType<typeof createApp> | undefined
export default { async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/__test/') && request.headers.get('Authorization') === 'Bearer w29-local-control') {
    if (url.pathname === '/__test/revoke') denied = true
    if (url.pathname === '/__test/allow') denied = false
    return Response.json({ denied })
  }
  app ??= createApp(config, env)
  return app.fetch(request, env, ctx)
} }
