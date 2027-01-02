// `ref_equality` and `ref_immutable`, enforced by the SDK in the write batch. The database
// triggers enforce the same rules while they exist and refuse first.
import type { InstanceConfig } from './config'
import { refEqualityBroken, type RefEqualityConstraint } from './entity-constraints'
import { quote } from './migrations/schema'

export interface Assertion { before: string; after: string }
/** A stored ref of `entity` that must keep its value while `referrer.hop` points at the row. */
export interface ImmutableCheck { marker: string; field: string; referrer: string; hop: string }

type Config = Pick<InstanceConfig, 'entities'>
const marker = 'workbase_relation_rule'
const markerFor = (entity: string, index: number) => `${marker}:${entity}:${index}`
const constraintsOf = (config: Config, entity: string) => (config.entities[entity].constraints ?? []).map((constraint, index) => ({ constraint, index }))

export function refEqualities(config: Config, entity: string): { constraint: RefEqualityConstraint; index: number; target: string }[] {
  if (!Object.hasOwn(config.entities, entity)) return []
  return constraintsOf(config, entity).flatMap(({ constraint, index }) => constraint.kind === 'ref_equality'
    ? [{ constraint, index, target: config.entities[entity].fields[constraint.through].entity! }] : [])
}
/** True for a row, named `row`, of the constrained entity that breaks the equality. */
export const equalityBroken = (row: string, target: string, constraint: RefEqualityConstraint) =>
  refEqualityBroken(row, quote(target), quote(constraint.field), quote(constraint.through), quote(constraint.targetField), 'workbase_target')

// SQLite evaluates a constant expression even when no row matches, so the path names a column.
const refuse = (path: string, column: string) => `SELECT json_extract('{}', '${path}' || substr(${column},1,0))`

/** Assertions for written rows of `entity`, on both sides of every equality it takes part in.
 * The selector goes between `before` and `after` and names rows of `entity`. */
export function equalityAssertions(config: Config, entity: string): Assertion[] {
  if (!Object.hasOwn(config.entities, entity)) return []
  const table = quote(entity)
  const own = refEqualities(config, entity).map(({ constraint, index, target }) => ({
    before: `${refuse(markerFor(entity, index), `${table}."id"`)} FROM ${table} WHERE `,
    after: ` AND (${equalityBroken(table, target, constraint)})`,
  }))
  const referencing = Object.keys(config.entities).flatMap(source => refEqualities(config, source)
    .filter(equality => equality.target === entity)
    .map(({ constraint, index }) => ({
      before: `${refuse(markerFor(source, index), 'workbase_source."id"')} FROM ${quote(source)} AS workbase_source WHERE workbase_source.${quote(constraint.through)} IN (SELECT ${table}."id" FROM ${table} WHERE `,
      after: `) AND (${equalityBroken('workbase_source', entity, constraint)})`,
    })))
  return [...own, ...referencing]
}

export function immutableChecks(config: Config, entity: string): ImmutableCheck[] {
  if (!Object.hasOwn(config.entities, entity)) return []
  return constraintsOf(config, entity).flatMap(({ constraint, index }) => constraint.kind === 'ref_immutable'
    ? [{ marker: markerFor(entity, index), field: constraint.field, referrer: constraint.referencedBy.entity, hop: constraint.referencedBy.field }] : [])
}

/** The constraint named by a failed assertion, if the error is one. */
export function failedRelationRule(error: unknown, config: Config): { kind: 'ref_equality' | 'ref_immutable'; constraintId: string } | undefined {
  const match = new RegExp(`${marker}:([a-z][a-z0-9_]*):([0-9]{1,2})`).exec(String(error))
  if (!match || !Object.hasOwn(config.entities, match[1])) return
  const constraint = config.entities[match[1]].constraints?.[Number(match[2])]
  if (constraint && constraint.kind !== 'unique') return { kind: constraint.kind, constraintId: `${match[1]}.${constraint.name}` }
}
