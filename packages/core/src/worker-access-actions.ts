import { registerPostCommit } from './execution/post-commit'
import { z } from 'zod'
import type { InstanceConfig } from './config'
import type { RuntimeEnv } from './types'
import type { AtomicOperation } from './execution/types'
import { userLinkCommands, registerUserLinkAction } from './user-links'
import { kernelFor } from './kernel/registry'
import { accountCommand } from './account-action-conditions'
import { rowInvitationGuard } from './row-invitations'
import { invitationAccountUnique } from './user-link-eligibility'
import { invitationRole } from './worker-access'
import { issuerGuard } from './organization-rules'
import { expireInvitations } from './invitation-expiry'
import { actorAccountId } from './policies'
import { ApiError } from './errors'
import { randomToken, sha256, ulid } from './crypto'

export { isAccountAccessCommand } from './account-command'
/** Internal command schemas own the path id. HTTP input is parsed separately,
 * and cannot supply selectors, grants or server credential destinations. */
export function workerAccessCommands(config: InstanceConfig, env?: RuntimeEnv): AtomicOperation<any>[] {
  return Object.keys(config.effectiveAccess?.accountLinks ?? {}).flatMap(entity => {
    // Only record-action links supersede pending row invitations.
    const commands = userLinkCommands(config, 'record-action')
    const link = commands.find(command => command.name === `${entity}/link_account`)!
    const unlink = commands.find(command => command.name === `${entity}/remove_access`)!
    const id = z.string().min(1).meta({ referenceEntity: entity })
    const adapt = (target: AtomicOperation<any>, name: string): AtomicOperation<any> => {
      const map = (input: any) => ({ rowId: input.id, ...(name === 'link_account' ? { userId: input.user_id } : {}) })
      return registerUserLinkAction({ name: accountCommand(entity, name), permission: target.permission,
        input: name === 'link_account' ? z.strictObject({ id, user_id: z.string().min(1) }) : z.strictObject({ id }),
        async prepare(ctx, input) {
          try { return await target.prepare?.(ctx, map(input)) }
          catch (error) { if (error instanceof ApiError && error.status === 404) throw new ApiError(404, 'not_found'); throw error }
        },
        plan: (ctx, input) => target.plan(ctx, map(input)),
      })
    }
    const cancel = registerUserLinkAction({ name: accountCommand(entity, 'cancel_invite'), permission: { entity, operation: 'update' }, input: z.strictObject({ id }),
      plan(ctx, input) {
        const guard = issuerGuard(ctx.config, ctx.scope, 'invitations.revoke', undefined, role => role === ctx.scope.role)
        return { rules: [{ name: 'cancel_invite', statements: [{
          sql: `UPDATE invitations SET revoked_at=? WHERE organization_id=? AND target_entity=? AND target_row=? AND accepted_at IS NULL AND revoked_at IS NULL AND declined_at IS NULL AND expired_at IS NULL AND expires_at>? AND ${guard.sql}`,
          bindings: [ctx.now, ctx.scope.organizationId, entity, input.id, ctx.now, ...guard.values], expectRows: 1,
        }] }], event: { operation: 'invitation.revoked', entity, entityId: input.id }, result: { status: 200, body: { id: input.id } } }
      },
    }, 'invitations.revoke')
    const invite = registerPostCommit(registerUserLinkAction({ name: accountCommand(entity, 'invite'), permission: { entity, operation: 'create' }, input: z.strictObject({ id, email: z.string().trim().pipe(z.email()).transform(email => email.toLowerCase()) }),
      async prepare(ctx, input) {
        const unique = invitationAccountUnique(ctx.config, ctx.scope.organizationId, { entity, row: input.id }, input.email)
        if (!await ctx.reader.first({ sql: `SELECT 1 WHERE ${unique.sql}`, bindings: unique.bindings })) throw new ApiError(409, 'account_already_linked')
        // Prepare the unsigned selector and mail metadata outside config/locks.
        const role = invitationRole(ctx.config, entity)
        const token = randomToken(), deliveryToken = randomToken(), invitationId = ulid(), outboxId = ulid()
        const expires = new Date(Date.now() + 7 * 86400000).toISOString()
        const port = kernelFor(ctx.config).invitationMail
        const url = await port.copyLink(env!, token)
        const guard = rowInvitationGuard(ctx.config, ctx.scope, { entity, row: input.id })
        const mail = await port.prepare(env!, ctx.config, outboxId, ctx.scope.organizationId, input.email, deliveryToken, {
          inviterId: actorAccountId(ctx.scope), role, expiresAt: expires, kind: 'invite', invitationId,
          eligible: async () => !!await env!.DB.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.values).first(),
        })
        return { role, invitationId, outboxId, expires, hash: await sha256(token), deliveryHash: await sha256(deliveryToken), url, mail, deliveryStatus: () => port.status(env!, ctx.config, outboxId) }
      },
      plan(ctx, input) {
        const p = ctx.prepared
        const guard = rowInvitationGuard(ctx.config, ctx.scope, { entity, row: input.id })
        const unique = invitationAccountUnique(ctx.config, ctx.scope.organizationId, { entity, row: input.id }, input.email)
        return { rules: [{ name: 'invite', statements: [
          // Expire stale rows before the partial unique indexes are checked.
          ...expireInvitations(ctx.scope.organizationId, input.email, { entity, row: input.id }), {
          sql: `INSERT INTO invitations (id,organization_id,email,role,token_hash,delivery_token_hash,expires_at,inviter_id,created_at,delivery_outbox_id,target_entity,target_row) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard.sql} AND ${unique.sql}`,
          bindings: [p.invitationId, ctx.scope.organizationId, input.email, p.role, p.hash, p.deliveryHash, p.expires, actorAccountId(ctx.scope), ctx.now, p.outboxId, entity, input.id, ...guard.values, ...(unique.bindings ?? [])], expectRows: 1,
          diagnose: { sql: `SELECT ${unique.sql} AS ok`, bindings: unique.bindings }, failureCode: 'account_already_linked',
        }, p.mail.intent(p.expires)] }], event: { operation: 'invitation.created', entity: 'invitations', entityId: p.invitationId },
          result: { status: 201, body: { invitation_id: p.invitationId, expires_at: p.expires, accept_url: p.url,
            delivery: { status: 'unknown', attempts: 0, sent_at: null, error: 'email_delivery_unknown' } } } }
      },
    }), async (prepared, result) => {
      try {
        await prepared.mail.deliver()
        return { ...result, body: { ...result.body, delivery: await prepared.deliveryStatus() } }
      } catch {
        console.error(JSON.stringify({ event: 'invitation_post_commit_failed', outboxId: prepared.outboxId }))
        return result
      }
    })
    return [invite, cancel, adapt(link, 'link_account'), adapt(unlink, 'unlink_account')]
  })
}
