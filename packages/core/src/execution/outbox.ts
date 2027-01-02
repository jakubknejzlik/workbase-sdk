import type { AuditEvent } from '../audit-event'
import { pendingHistory } from '../operational-history'
import type { GuardedStatement } from './types'

export function outboxInsert(event: AuditEvent, history: boolean, guard?: { sql: string; bindings?: readonly (string | number | null)[] }): GuardedStatement {
  return { sql: `INSERT INTO audit_outbox (event_id,organization_id,payload,created_at${history ? ',operational_history' : ''}) SELECT ?,?,?,?${history ? `,${pendingHistory('audit_outbox')}` : ''}${guard ? ` WHERE ${guard.sql}` : ''}`,
    bindings: [event.event_id, event.organization_id, JSON.stringify(event), event.occurred_at, ...(guard?.bindings ?? [])], outboxEvent: event, expectRows: 1 }
}

