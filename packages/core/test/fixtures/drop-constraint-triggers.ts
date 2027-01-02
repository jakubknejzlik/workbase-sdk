import { env } from 'cloudflare:workers'
import { expect } from 'vitest'

/** Leaves only the SDK's own checks, as a later step will. */
export async function dropConstraintTriggers() {
  const select = "SELECT name FROM sqlite_schema WHERE type='trigger' AND (name GLOB 'workbase_ref_equality_*' OR name GLOB 'workbase_ref_immutable_*')"
  const { results } = await env.DB.prepare(select).all<{ name: string }>()
  expect(results.length).toBeGreaterThan(0)
  for (const { name } of results) await env.DB.prepare(`DROP TRIGGER "${name}"`).run()
  expect((await env.DB.prepare(select).all()).results).toEqual([])
}
