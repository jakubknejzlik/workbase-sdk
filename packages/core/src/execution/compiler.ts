import { writeGuard, policyCapture, policyAssertion, policyMutation } from './policies'
import type { AtomicPlan, EntityRuleGuard, StorePlan, SqlStatement, SqlValue } from './types'
import { settlePendingHistory } from '../operational-history'
import { quote } from '../migrations/schema'
import { UnsupportedAtomicOperation } from './errors'

function description(value: unknown): void {
  if (typeof value === 'function' || (value && typeof value === 'object' && 'then' in value)) throw new UnsupportedAtomicOperation('Plans must be synchronous descriptions')
  if (Array.isArray(value)) value.forEach(description)
  else if (value && typeof value === 'object') Object.values(value).forEach(description)
}
export function validatePlan(plan: AtomicPlan): void {
  description(plan)
  if (plan.remoteCall || plan.dependsOnPriorWrite) throw new UnsupportedAtomicOperation('Remote calls and JavaScript dependencies on writes require a workflow')
  if (plan.databases?.some(db => db !== 'primary') || (plan.databases?.length ?? 0) > 1) throw new UnsupportedAtomicOperation('An atomic plan targets exactly one database')
  if (!plan.rules?.length || !plan.rules.some(rule => rule.statements.length)) throw new UnsupportedAtomicOperation('An atomic plan needs SQL rules')
  if (plan.rules.some(rule => rule.statements.some(statement => 'policyGuard' in statement || 'ruleGuard' in statement))) throw new UnsupportedAtomicOperation('Policy guard metadata is execution-owned')
}
export function readOnly(query: SqlStatement): void {
  // Deliberately narrow. WITH/PRAGMA and multi-statement SQL are not reader capabilities.
  if (!/^\s*SELECT\b/i.test(query.sql) || /;|--|\/\*/.test(query.sql)) throw new UnsupportedAtomicOperation('Preparation and diagnosis accept one SELECT only')
}
/** Finds the rows a statement writes and asserts their declared entity rules after the plan. */
function ruleRows(guard: EntityRuleGuard, runId: string, index: number, policyIndex: number) {
  const table = quote(guard.entity)
  const prefix = `rule_check_${index}:`
  const captured = (cast: string, key: string) => ({ sql: `${table}.${key} IN (SELECT ${cast} FROM atomic_assert WHERE run_id=? AND substr(rule,1,?)=?)`, prefix: guard.rows === 'policy' ? `policy_${policyIndex}:` : prefix })
  const assert = (selector: string, bindings: readonly SqlValue[]) => ({ sql: `${guard.assertion.before}(${selector})${guard.assertion.after}`, bindings })
  const steps = -((index + 1) * 1000000 + 1000000000000)
  const capture = (source: string, bindings: readonly SqlValue[]): SqlStatement => ({
    sql: `INSERT INTO atomic_assert (run_id,rule,step,ok) SELECT ?,? || written.row_position,${steps}-ROW_NUMBER() OVER (),1 FROM (${source}) AS written`,
    bindings: [runId, prefix, ...bindings],
  })
  if (guard.rows === 'table') return { assertion: assert('1=1', []) }
  if (guard.rows === 'id') return { assertion: assert(`${table}.id=?`, [guard.id!]) }
  const selected = guard.rows === 'policy' ? captured('substr(rule,?)', 'id') : captured('CAST(substr(rule,?) AS INTEGER)', 'rowid')
  const bindings = [selected.prefix.length + 1, runId, selected.prefix.length, selected.prefix]
  const assertion = assert(selected.sql, bindings)
  if (guard.rows === 'policy') return { assertion }
  if (guard.rows === 'inserted') return { assertion,
    after: capture(`SELECT rowid AS row_position FROM ${table} WHERE rowid<=last_insert_rowid() ORDER BY rowid DESC LIMIT (SELECT changes())`, []) }
  // As for policy captures, the predicate is evaluated once and the captured rows are written.
  return { assertion,
    before: capture(`SELECT rowid AS row_position FROM ${table} WHERE ${guard.where!.sql}`, guard.where!.bindings ?? []),
    mutation: { sql: `${guard.mutation!.sql} WHERE ${selected.sql}`, bindings: [...(guard.mutation!.bindings ?? []), ...bindings] } }
}
/** Assertions immediately follow their writes: changes() therefore refers to that write. */
export function compile(plan: StorePlan): SqlStatement[] {
  description(plan)
  const sql: SqlStatement[] = []
  const postImages: SqlStatement[] = []
  const ruleImages: SqlStatement[] = []
  const histories: SqlStatement[] = []
  let ruleIndex = 0
  let step = 0
  let policyIndex = 0
  if (!plan.rules?.length || !plan.rules.some(rule => rule.statements.length)) throw new UnsupportedAtomicOperation('An atomic plan needs SQL rules')
  for (const rule of plan.rules) {
    if (!/^[a-z][a-z0-9_]*$/.test(rule.name)) throw new UnsupportedAtomicOperation('Invalid rule name')
    for (const statement of rule.statements) {
      if (statement.bindings?.some(value => value !== null && typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value)))) throw new UnsupportedAtomicOperation('SQL bindings must be values known before execution')
      if (statement.database && statement.database !== 'primary') throw new UnsupportedAtomicOperation('Cross-database statement')
      if (!/^\s*(INSERT|UPDATE|DELETE)\b/i.test(statement.sql) || /;|--|\/\*/.test(statement.sql) || /^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`\[]?atomic_assert\b/i.test(statement.sql)) throw new UnsupportedAtomicOperation('Rules accept one domain DML statement only')
      if (statement.expectRows !== undefined && statement.expectRows !== 1 && statement.expectRows !== '>=1') throw new UnsupportedAtomicOperation('Unsupported row expectation')
      if (statement.diagnose) readOnly(statement.diagnose)
      const guard = writeGuard(statement)
      // Adapter-owned unguarded statements must not shift receipt capture identities.
      const index = guard ? policyIndex++ : -1
      if (guard) sql.push(...policyCapture(guard, plan.runId, index))
      const rows = statement.ruleGuard && ruleRows(statement.ruleGuard, plan.runId, ruleIndex++, index)
      if (rows?.before) sql.push(rows.before)
      sql.push(rows?.mutation ?? (guard ? policyMutation(statement, guard, plan.runId, index) : { sql: statement.sql, bindings: statement.bindings }))
      // Directly after the write: it reads its changes() and leaves the same value behind.
      if (rows?.after) sql.push(rows.after)
      if (rows) ruleImages.push(rows.assertion)
      if (statement.expectRows !== undefined) sql.push({
        sql: `INSERT INTO atomic_assert (run_id,rule,step,${guard && !statement.diagnose ? 'ok,policy_ok' : 'ok'}) VALUES (?,?,?,${guard && !statement.diagnose ? '1,' : ''}(SELECT changes()) ${statement.expectRows === 1 ? '=' : '>='} 1)`,
        bindings: [plan.runId, rule.name, step++],
      })
      // Last in the batch, so that no rule's changes() refers to the follow-up.
      if (statement.outboxHistory && statement.outboxEvent) histories.push(settlePendingHistory('audit_outbox', statement.outboxEvent.event_id))
      if (guard) {
        const assertion = policyAssertion(guard, plan.runId, index)
        postImages.push({ sql: `INSERT INTO atomic_assert (run_id,rule,step,ok,policy_ok) VALUES (?,?,?,1,(${assertion.sql}))`, bindings: [plan.runId, 'policy_violation', step++, ...(assertion.bindings ?? [])] })
      }
    }
  }
  sql.push(...postImages, ...ruleImages, ...histories)
  sql.push({ sql: 'DELETE FROM atomic_assert WHERE run_id=?', bindings: [plan.runId] })
  return sql
}
