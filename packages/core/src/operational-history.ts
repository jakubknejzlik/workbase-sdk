// Application side of the operational evidence triggers. Each fragment belongs to the
// statement that writes the source row and appends only while the matching trigger
// is missing, so exactly one of the two writes an entry. A later step removes the check.
import type { InstanceConfig } from './config'
import { boundKernel } from './kernel/registry'

const codes = {
  webhook_deliveries: ['delivery_failed', 'delivery_interrupted'],
  audit_outbox: ['audit_delivery_failed'],
  email_outbox: ['email_send_failed', 'email_send_timeout'],
} as const
type Table = keyof typeof codes

const unlessTrigger = (trigger: string, kept: string, appended: string) =>
  `CASE WHEN EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='${trigger}') THEN ${kept} ELSE ${appended} END`
const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const snapshot = (state: 'pending' | 'failed', code: string, attempts: string) =>
  `json_object('occurred_at',${timestamp},'state','${state}','error_code','${code}','attempts',${attempts})`

/** `operational_history` value for a newly inserted pending row, which has no attempts yet. */
export const pendingHistory = (table: Table) =>
  unlessTrigger(`${table}_evidence_pending`, "'[]'", `json_array(${snapshot('pending', 'backlog_pending', '0')})`)

/** `SET` assignment for an update that stores an error and leaves `attempts` unchanged. */
export function failureHistory(table: Table, state: 'pending' | 'failed', error: string): string {
  const allowed: readonly string[] = codes[table]
  const code = allowed.includes(error) ? error : allowed[0]
  return `operational_history=${unlessTrigger(`${table}_evidence_failure`, 'operational_history', `json_insert(operational_history,'$[#]',${snapshot(state, code, 'attempts')})`)}`
}

const relaySnapshot = "json_object('occurred_at',?1,'backlog',?2,'oldest_age_seconds',?3,'failed',?4,'delivered',?5,'webhook_delivered',?6,'errors',?7)"
/** Relay run values bound as ?1..?7 in the column order of `_ops_relay_run` after `id`. */
export const relayInsertHistory = unlessTrigger('ops_relay_evidence_insert', "'[]'", `json_array(${relaySnapshot})`)
export const relayUpdateHistory = unlessTrigger('ops_relay_evidence_update', 'operational_history', `json_insert(operational_history,'$[#]',${relaySnapshot})`)

/**
 * The audit plugin's migration adds `audit_outbox.operational_history`; without it the column does not exist.
 * Execution snapshots drop `plugins` from their config, so the bound registry is asked first.
 */
export const hasAuditHistory = (config: InstanceConfig) =>
  !!(boundKernel(config) ?? config).plugins?.some(plugin => plugin.name === 'audit' && plugin.migrations?.some(migration => migration.name === '003_operational_evidence'))
