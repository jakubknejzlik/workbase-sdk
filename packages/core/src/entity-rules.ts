// Declared field rules (enum, bool, min) and two-field entity checks, enforced by the SDK.
// The expressions are the very ones the schema renderer puts into CHECK constraints, so
// SQL CHECK semantics apply: a comparison with a null value passes.
import type { InstanceConfig } from './config'
import { physicalTable, quote } from './migrations/schema'
import { equalityAssertions, equalityBroken, refEqualities, type Assertion } from './relation-rules'

export interface EntityRule { name: string; sql: string }
export interface EntityRuleViolation { entity: string; id: string; organizationId: string; rules: string[] }

const marker = 'workbase_entity_rule'

export function entityRules(config: Pick<InstanceConfig, 'entities'>, entity: string): EntityRule[] {
  if (!Object.hasOwn(config.entities, entity)) return []
  const definition = config.entities[entity]
  const table = physicalTable(entity, definition)
  return [
    ...table.columns.flatMap(column => column.checks.map(sql => ({ name: column.name, sql }))),
    ...table.checks.map((sql, i) => ({ name: `${definition.checks[i].left} ${definition.checks[i].op} ${definition.checks[i].right}`, sql })),
  ]
}

/** Joined as a balanced tree: a flat chain would reach D1's expression depth limit. */
const balanced = (parts: readonly string[], operator: string): string => parts.length === 1 ? parts[0]
  : `(${balanced(parts.slice(0, parts.length >> 1), operator)} ${operator} ${balanced(parts.slice(parts.length >> 1), operator)})`
const broken = (rules: readonly EntityRule[]) => balanced(rules.map(rule => `NOT (${rule.sql})`), 'OR')

/** The two halves of a read-only statement that returns nothing for valid rows and raises a
 * named error for a selected row that breaks a rule, rolling back the surrounding D1 batch.
 * SQLite has no RAISE outside triggers; an invalid JSON path is its one error with our own text. */
export function entityRuleAssertion(config: Pick<InstanceConfig, 'entities'>, entity: string): { before: string; after: string } | undefined {
  const rules = entityRules(config, entity)
  if (!rules.length) return
  const cases = rules.map((rule, i) => `WHEN NOT (${rule.sql}) THEN '${marker}:${entity}:${i}'`).join(' ')
  return { before: `SELECT json_extract('{}', CASE ${cases} ELSE '$' END) FROM ${quote(entity)} WHERE `, after: ` AND (${broken(rules)})` }
}

/** Everything asserted on written rows after the plan: declared rules and `ref_equality`. */
export function entityAssertions(config: Pick<InstanceConfig, 'entities'>, entity: string): Assertion[] {
  const rules = entityRuleAssertion(config, entity)
  return [...rules ? [rules] : [], ...equalityAssertions(config, entity)]
}

/** The rule named by a failed assertion, if the error is one. */
export function failedEntityRule(error: unknown, config: Pick<InstanceConfig, 'entities'>): { entity: string; rule: string } | undefined {
  const match = new RegExp(`${marker}:([a-z][a-z0-9_]*):([0-9]{1,4})`).exec(String(error))
  if (!match) return
  const rule = entityRules(config, match[1])[Number(match[2])]
  if (rule) return { entity: match[1], rule: rule.name }
}

/** Lists stored rows that break a declared rule or `ref_equality`, for use after a migration or script.
 * It only reads, covers every organization and does not depend on CHECK constraints. */
export async function findEntityRuleViolations(db: D1Database, config: Pick<InstanceConfig, 'entities'>): Promise<EntityRuleViolation[]> {
  const violations: EntityRuleViolation[] = []
  for (const entity of Object.keys(config.entities)) {
    const rules = [...entityRules(config, entity),
      ...refEqualities(config, entity).map(({ constraint, target }) => ({ name: `ref_equality:${constraint.name}`, sql: `NOT (${equalityBroken(quote(entity), target, constraint)})` }))]
    if (!rules.length) continue
    // One text column lists the broken rules, so many rules never exceed D1's column limit.
    const flags = balanced(rules.map((rule, i) => `CASE WHEN NOT (${rule.sql}) THEN '${i},' ELSE '' END`), '||')
    const sql = `SELECT id AS row_id, organization_id AS row_organization, rowid AS row_position, ${flags} AS broken FROM ${quote(entity)} WHERE rowid>? AND (${broken(rules)}) ORDER BY rowid LIMIT 500`
    for (let after = Number.MIN_SAFE_INTEGER; ;) {
      const { results } = await db.prepare(sql).bind(after).all<{ row_id: string; row_organization: string; row_position: number; broken: string }>()
      if (!results.length) break
      for (const row of results) violations.push({ entity, id: String(row.row_id), organizationId: String(row.row_organization),
        rules: String(row.broken).split(',').filter(Boolean).map(i => rules[Number(i)].name) })
      after = Number(results.at(-1)!.row_position)
    }
  }
  return violations
}
