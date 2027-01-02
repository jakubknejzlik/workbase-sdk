// Application side of the operational evidence triggers. Each fragment or follow-up statement
// appends only while the matching trigger is missing, so exactly one of the two writes an entry.
// A later step removes the check.
//
// `sqlite_schema` has no index, so every evaluated check scans it. The `settle*` statements run
// in the same batch as the write and reach the check only for a row that the trigger left
// without its entry; hot write paths use them to keep their rows-read budgets.
import type { InstanceConfig } from './config'
import type { SqlStatement } from './execution/types'
import { boundKernel } from './kernel/registry'

const codes = {
  webhook_deliveries: ['delivery_failed', 'delivery_interrupted'],
  audit_outbox: ['audit_delivery_failed'],
  email_outbox: ['email_send_failed', 'email_send_timeout'],
} as const
type Table = keyof typeof codes

const triggerExists = (trigger: string) => `EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='${trigger}')`
const unlessTrigger = (trigger: string, kept: string, appended: string) =>
  `CASE WHEN ${triggerExists(trigger)} THEN ${kept} ELSE ${appended} END`
const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const snapshot = (state: 'pending' | 'failed', code: string, attempts: string) =>
  `json_object('occurred_at',${timestamp},'state','${state}','error_code','${code}','attempts',${attempts})`

/** `operational_history` value for a newly inserted pending row, which has no attempts yet. */
export const pendingHistory = (table: Table) =>
  unlessTrigger(`${table}_evidence_pending`, "'[]'", `json_array(${snapshot('pending', 'backlog_pending', '0')})`)

/**
 * Follow-up for a pending row inserted earlier in the same batch without `operational_history`.
 * After an `INSERT OR IGNORE`, run it directly after the insert with `onlyIfInserted`.
 */
export function settlePendingHistory(table: 'audit_outbox' | 'webhook_deliveries', eventId: string, onlyIfInserted = false): SqlStatement {
  return { sql: `UPDATE ${table} SET operational_history=json_array(${snapshot('pending', 'backlog_pending', '0')}) WHERE event_id=?${onlyIfInserted ? ' AND changes()=1' : ''} AND CASE WHEN operational_history='[]' THEN NOT ${triggerExists(`${table}_evidence_pending`)} ELSE 0 END`, bindings: [eventId] }
}

/** `SET` assignment for an update that stores an error and leaves `attempts` unchanged. */
export function failureHistory(table: Table, state: 'pending' | 'failed', error: string): string {
  const allowed: readonly string[] = codes[table]
  const code = allowed.includes(error) ? error : allowed[0]
  return `operational_history=${unlessTrigger(`${table}_evidence_failure`, 'operational_history', `json_insert(operational_history,'$[#]',${snapshot(state, code, 'attempts')})`)}`
}

/**
 * Follow-up for the relay upsert in the same batch. The triggers append the row's own values,
 * so a last entry equal to them means the run is already recorded.
 */
export const settleRelayHistory = (() => {
  const entry = "json_object('occurred_at',ts,'backlog',backlog,'oldest_age_seconds',oldest_age_seconds,'failed',failed,'delivered',delivered,'webhook_delivered',webhook_delivered,'errors',errors)"
  const missing = (trigger: string) => `NOT ${triggerExists(trigger)}`
  return `UPDATE _ops_relay_run SET operational_history=json_insert(operational_history,'$[#]',${entry}) WHERE id=1 AND CASE WHEN json_extract(operational_history,'$[#-1]') IS ${entry} THEN 0 WHEN operational_history='[]' THEN ${missing('ops_relay_evidence_insert')} ELSE ${missing('ops_relay_evidence_update')} END`
})()

/** One day of relay runs every 5 minutes, at most about 70 KB. D1 limits a value to 2 MB and a statement,
 * which is also how an export writes the row, to 100 KB. */
export const MAX_RELAY_HISTORY = 288

/**
 * Keeps the newest relay runs. Run it in the same batch before the relay upsert: the value then has
 * room for the new entry, also when a trigger appends it and when the stored value is already at the limit.
 */
export const trimRelayHistory = `UPDATE _ops_relay_run SET operational_history=(SELECT json_group_array(json(value)) FROM (SELECT value FROM json_each(_ops_relay_run.operational_history) WHERE key>json_array_length(_ops_relay_run.operational_history)-${MAX_RELAY_HISTORY} ORDER BY key)) WHERE id=1 AND json_array_length(operational_history)>=${MAX_RELAY_HISTORY}`

/**
 * The audit plugin's migration adds `audit_outbox.operational_history`; without it the column does not exist.
 * Execution snapshots drop `plugins` from their config, so the bound registry is asked first.
 */
export const hasAuditHistory = (config: InstanceConfig) =>
  !!(boundKernel(config) ?? config).plugins?.some(plugin => plugin.name === 'audit' && plugin.migrations?.some(migration => migration.name === '003_operational_evidence'))
