/** DDL that predates the check, by file, statement and number of occurrences.
 * Released migrations never change, so their entries only grow when a new release
 * ships a migration that ts-query cannot write. */
export const releasedDdl: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  // Released migrations and their sources.
  'packages/core/src/migrations/better-auth-schema.ts': {
    'CREATE INDEX account_userId_idx': 1,
    'CREATE INDEX session_userId_idx': 1,
    'CREATE INDEX verification_identifier_idx': 1,
    'CREATE TABLE account': 1,
    'CREATE TABLE email_outbox_new': 1,
    'CREATE TABLE identity_link_grants': 1,
    'CREATE TABLE rateLimit': 1,
    'CREATE TABLE session': 1,
    'CREATE TABLE user': 1,
    'CREATE TABLE verification': 1,
    'CREATE UNIQUE INDEX account_issuer_accountId_uidx': 1,
    'CREATE UNIQUE INDEX identities_issuer_subject_idx': 1,
    'DROP TABLE email_outbox': 1,
  },
  'packages/core/src/migrations/email-delivery-schema.ts': {
    'ALTER TABLE email_outbox': 4,
  },
  'packages/core/src/migrations/operational-evidence.ts': {
    'ALTER TABLE ${}': 1,
    'ALTER TABLE _ops_relay_run': 1,
    'ALTER TABLE webhook_deliveries': 1,
    'CREATE INDEX ${}_evidence_org': 1,
  },
  'packages/core/src/migrations/sdk-baseline.ts': {
    'CREATE INDEX users_org_idx': 1,
    'CREATE TABLE users': 1,
  },
  'packages/core/src/migrations/system-schema.ts': {
    'ALTER TABLE invitations': 2,
    'CREATE INDEX access_tokens_org_idx': 1,
    'CREATE INDEX audit_outbox_pending_idx': 1,
    'CREATE INDEX identities_user_idx': 1,
    'CREATE INDEX invitations_org_idx': 1,
    'CREATE INDEX memberships_org_role_idx': 1,
    'CREATE INDEX security_log_org_idx': 1,
    'CREATE INDEX sessions_user_idx': 1,
    'CREATE INDEX webhook_pending_idx': 1,
    'CREATE TABLE access_tokens': 1,
    'CREATE TABLE atomic_assert': 1,
    'CREATE TABLE audit_outbox': 1,
    'CREATE TABLE email_outbox': 1,
    'CREATE TABLE idempotency_keys': 1,
    'CREATE TABLE identities': 1,
    'CREATE TABLE instance_meta': 1,
    'CREATE TABLE invitations': 1,
    'CREATE TABLE memberships': 1,
    'CREATE TABLE organizations': 1,
    'CREATE TABLE security_log': 1,
    'CREATE TABLE sessions': 1,
    'CREATE TABLE users': 1,
    'CREATE TABLE webhook_deliveries': 1,
  },
  'packages/core/src/ops-schema.ts': {
    'CREATE TABLE _ops_relay_run': 1,
  },
  'packages/core/src/workflow-schema.ts': {
    'CREATE INDEX workflow_holds_expiry_idx': 1,
    'CREATE INDEX workflow_runs_due_idx': 1,
    'CREATE INDEX workflow_runs_org_idx': 1,
    'CREATE TABLE workflow_holds': 1,
    'CREATE TABLE workflow_runs': 1,
    'CREATE TABLE workflow_steps': 1,
  },
  'packages/plugins/audit/src/migrations/001-adopt-outbox.ts': {
    'CREATE INDEX audit_outbox_delivery_queue': 1,
  },
  'packages/plugins/audit/src/migrations/002-delivery-backoff.ts': {
    'ALTER TABLE audit_outbox': 1,
  },
  'packages/plugins/identity/src/migrations/001-profiles.ts': {
    'CREATE TABLE identity_profiles': 1,
  },
  'packages/plugins/machine-credentials/src/migrations/001-adopt-tokens.ts': {
    'CREATE INDEX access_tokens_live_issuer': 1,
  },
  'packages/plugins/mail-outbox/src/migrations/001-adopt-delivery.ts': {
    'ALTER TABLE email_outbox': 4,
    'CREATE INDEX email_outbox_delivery_queue': 1,
  },
  'packages/plugins/mail-outbox/src/migrations/002-sender-name.ts': {
    'ALTER TABLE email_outbox': 1,
  },
  'packages/plugins/members/src/migrations/001-scopes.ts': {
    'ALTER TABLE invitations': 1,
    'ALTER TABLE memberships': 1,
    'CREATE UNIQUE INDEX memberships_scope_user': 1,
  },
  'packages/plugins/members/src/migrations/002-pending-invitations.ts': {
    'ALTER TABLE invitations': 2,
  },
  'packages/plugins/members/src/migrations/003-recipients.ts': {
    'ALTER TABLE invitations': 4,
    'DROP INDEX invitations_one_pending_email': 1,
  },
  'packages/plugins/members/src/migrations/004-row-invitations.ts': {
    'ALTER TABLE invitations': 2,
    'CREATE UNIQUE INDEX invitations_one_pending_row': 1,
  },
  'packages/plugins/members/src/migrations/005-delivery-credential.ts': {
    'ALTER TABLE invitations': 1,
  },
  'packages/plugins/organizations/src/migrations/001-adopt-scopes.ts': {
    'CREATE TABLE organization_scopes': 1,
  },
  // Not migrations: statements that existed before the check.
  // Fixed bootstrap of a migration ledger.
  'packages/core/src/infra/d1-migrations.ts': {
    'CREATE TABLE _migrations': 1,
  },
  // Fixed bootstrap of a migration ledger.
  'packages/core/src/kernel/migrations.ts': {
    'CREATE TABLE _plugin_migrations': 1,
  },
  // Assembles the CREATE TABLE from ts-query clauses in the released layout.
  'packages/core/src/migrations/ddl.ts': {
    'CREATE TABLE ${}': 1,
  },
  // Text that describes a destructive change; it is never executed.
  'packages/core/src/migrations/planner.ts': {
    'DROP TABLE ${}': 1,
  },
  // Search and replacement text that edits the released system schema.
  'packages/core/src/migrations/schema.ts': {
    'CREATE TABLE identities': 2,
  },
  // Index that the configuration MCP appends to an instance migration.
  'packages/mcp/src/planning.ts': {
    'CREATE INDEX ${}': 1,
  },
  // The same MCP index, rebuilt to verify an SDK upgrade.
  'packages/mcp/src/sdk-upgrade-worker.ts': {
    'CREATE INDEX ${}': 1,
  },
}
