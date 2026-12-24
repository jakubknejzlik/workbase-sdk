// Test-only local Worker. Readback bypasses UI and query projections, never writes.
import worker from './list-v2-worker'
import type { RuntimeEnv } from '@workbasehq/core'
export default { async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext) {
  if (new URL(request.url).pathname === '/__c2a/readback') {
    const tables = ['worker', 'team', 'audit_outbox', 'idempotency_keys'] as const
    return Response.json(Object.fromEntries(await Promise.all(tables.map(async table => [table, (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results]))))
  }
  return worker.fetch(request, env, ctx)
} }
