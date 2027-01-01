import { describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import { createApp } from '@workbasehq/core/app'
import { KernelRegistry } from '@workbasehq/core/kernel/registry'
import { runtime, request, setup } from '@workbasehq/test-support/helpers'
import sample from '../../../core/test/fixtures/sample/config'
import { organizationCreationRule } from '../../../core/src/organizations'

const opsToken = 'synthetic-provision-ops'
const rows = async (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>('n')
const unscoped = () => env.DB.prepare('SELECT count(*) AS n FROM organizations o WHERE NOT EXISTS (SELECT 1 FROM organization_scopes s WHERE s.scope_id=o.id)').first('n')
const counts = async () => [await rows('organizations'), await rows('organization_scopes'), await rows('memberships')]

describe.each([['with the trigger', false], ['without the trigger', true]] as const)('organization scope creation %s', (_label, drop) => {
  async function start() {
    await setup(sample)
    if (drop) await env.DB.prepare('DROP TRIGGER organization_scope_created').run()
    const app = createApp(sample, { ...runtime(), OPS_TOKEN: opsToken })
    return { app, before: await counts() }
  }
  const provision = (app: ReturnType<typeof createApp>) => app.request('http://localhost/internal/organizations', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Internal-Token': opsToken }, body: JSON.stringify({ name: 'Provisioned', ownerEmail: 'owner.a@example.test' }),
  })

  it('creates exactly one scope row with a self-service organization', async () => {
    const { app, before } = await start()
    const response = await request(app, '/orgs', 'POST', { name: 'Created' })
    expect(response.status, await response.clone().text()).toBe(201)
    expect(await counts()).toEqual(before.map(n => n! + 1))
    expect(await unscoped()).toBe(0)
  })
  it('creates one scope row under concurrent provisioning', async () => {
    const { app, before } = await start()
    const responses = await Promise.all([provision(app), provision(app)])
    expect(responses.map(response => response.status).sort()).toEqual([200, 201])
    expect(await counts()).toEqual(before.map(n => n! + 1))
    expect(await unscoped()).toBe(0)
  })
  it('leaves no scope row after a refused write', async () => {
    const { app, before } = await start()
    // Ignore the owner membership so its in-batch assertion refuses the whole write.
    await env.DB.prepare('CREATE TRIGGER synthetic_refusal BEFORE INSERT ON memberships BEGIN SELECT RAISE(IGNORE); END').run()
    const response = await provision(app)
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'organization_conflict' })
    expect(await counts()).toEqual(before)
  })
})

it('creates organizations when the Organizations table does not exist', async () => {
  const { config } = new KernelRegistry({ ...sample, plugins: sample.plugins!.filter(plugin => plugin.name !== 'organizations') })
  await setup(config)
  const rule = await organizationCreationRule(config, runtime(), { id: 'owner-a', email: 'owner.a@example.test' }, 'plain', 'Plain', config.organizationOwnerRole)
  await env.DB.batch(rule.statements.map(statement => env.DB.prepare(statement.sql).bind(...(statement.bindings ?? []))))
  expect(await env.DB.prepare("SELECT name FROM organizations WHERE id='plain'").first('name')).toBe('Plain')
})
