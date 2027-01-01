import type { SqlStatement } from './execution/types'

const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const expire = (scope: string) => `UPDATE invitations SET expired_at=${now}
  WHERE ${scope} AND accepted_at IS NULL AND revoked_at IS NULL AND expired_at IS NULL AND declined_at IS NULL
    AND expires_at<=${now}`

/** Frees the pending slots of expired invitations. Every invitation insert runs
 * these first, in the same batch, so a refused insert rolls them back too. Same
 * rows as the Members expiry triggers, which a later release drops. */
export function expireInvitations(organizationId: string, email: string, target?: { entity: string; row: string }): SqlStatement[] {
  return [
    { sql: expire('scope_id=? AND lower(trim(email))=lower(trim(?))'), bindings: [organizationId, email] },
    ...(target ? [{ sql: expire('organization_id=? AND target_entity=? AND target_row=?'), bindings: [organizationId, target.entity, target.row] }] : []),
  ]
}
