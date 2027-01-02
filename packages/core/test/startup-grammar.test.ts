import { expect, it } from 'vitest'
import { defineInstance, type InstanceConfig } from '../src/config'
import { KernelRegistry } from '../src/kernel/registry'
import { validatePolicies } from '../src/policies'
import { validateQuery } from '../src/query/schema'
import { scopeOperations } from '../src/scope-operations'
import type { Scope } from '../src/types'

const roles = ['owner', 'editor', 'reader', 'guest']
const ref = (entity: string) => ({ type: 'ref' as const, entity })
function instance(policyRoles: string[]) {
  return defineInstance({
    id: 'startup', revision: 1, roles,
    entities: {
      parents: { fields: { title: { type: 'string' } }, relations: { children: { entity: 'children', field: 'parent_id', many: true } } },
      children: { fields: { title: { type: 'string' }, parent_id: ref('parents') }, relations: { parent: { entity: 'parents', field: 'parent_id' } } },
    },
    policies: { parents: Object.fromEntries(policyRoles.map(role => [role, { where: { title: { eq: role } } }])) },
  } as unknown as Parameters<typeof defineInstance>[0])
}
/** Counts how often a grammar is built: only building one enumerates the relations of an entity. */
function countBuilds(config: InstanceConfig, run: () => void) {
  const entity = config.entities.parents, relations = entity.relations
  let builds = 0
  entity.relations = new Proxy(relations, { ownKeys(target) { builds++; return Reflect.ownKeys(target) } })
  try { run() } finally { entity.relations = relations }
  return builds
}

it('validates every access rule against one grammar', () => {
  const one = instance(['owner']), all = instance(roles)
  expect(countBuilds(one, () => validatePolicies(one))).toBe(1)
  expect(countBuilds(all, () => validatePolicies(all))).toBe(1)
})
it('still rejects an invalid rule that follows valid ones', () => {
  const config = instance(roles)
  config.policies.parents.guest = { where: { missing: { eq: 'x' } } }
  expect(() => validatePolicies(config)).toThrow(/missing/)
  config.policies.parents.guest = { where: { title: { eq: '$actor.missing' } } }
  expect(() => validatePolicies(config)).toThrow('Unknown $actor field: missing')
})
it.each([[[]], [5], [true], ['']])('rejects %j as a condition but accepts an empty object', where => {
  const config = instance(roles)
  config.policies.parents.guest = { where: {} }
  expect(() => validatePolicies(config)).not.toThrow()
  config.policies.parents.guest = { where: where as never }
  expect(() => validatePolicies(config)).toThrow()
})
it('builds the query grammar once per registry and keeps entities apart', () => {
  const kernel = new KernelRegistry(instance([]), { authorization: 'trust' })
  const scope: Scope = { organizationId: 'org-a', actor: { type: 'user', id: 'startup' }, role: 'owner', correlationId: 'startup' }
  scopeOperations.set(scope, { operations: null })
  const query = (entity: string, field = 'title') => validateQuery(kernel, scope, { entity, limit: 1, select: [field], where: { title: { eq: 'x' } } })
  expect(countBuilds(kernel.config, () => { query('parents') })).toBeGreaterThan(0)
  expect(countBuilds(kernel.config, () => { query('parents') })).toBe(0)
  expect(query('children', 'parent_id').query.entity).toBe('children')
  expect(() => query('parents', 'parent_id')).toThrow()
})
