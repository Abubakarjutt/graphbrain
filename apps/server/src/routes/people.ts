import { can, type Action, type Role } from '@graphbrain/domain'
import { Hono } from 'hono'
import type { TransactionSql } from 'postgres'
import { z } from 'zod'
import type { AppDeps } from '../app'
import { requireUser, type AuthEnv } from '../auth'
import { forbidden, notFound } from '../errors'
import { asMember, isUuid, readBody, roleSchema } from '../request'

/** The member to change, once the actor's right to do so is certain. */
export async function findTarget(
  tx: TransactionSql,
  actor: Role,
  action: Action,
  orgId: string,
  id: string,
) {
  // Before looking, so that others learn nothing about which ids exist.
  if (!can(actor, action)) throw forbidden()
  if (!isUuid(id)) throw notFound()
  const [target] = await tx<{ role: Role; email: string; profile_email: string }[]>`
    select m.role, m.email, p.email as profile_email
    from memberships m join profiles p on p.id = m.user_id
    where m.org_id = ${orgId} and m.id = ${id}`
  if (!target) throw notFound()
  if (!can(actor, action, { role: target.role })) throw forbidden()
  return target
}

/**
 * Revokes the pending invitations this member sent and could not send any more
 * with `role`, or all of them when `role` is null because they are deactivated.
 */
async function revokeSent(
  tx: TransactionSql,
  orgId: string,
  membershipId: string,
  role: Role | null,
  now: Date,
) {
  const allowed = roleSchema.options.filter(
    (invited) => role !== null && can(role, 'people.invite', { role: invited }),
  )
  await tx`update invitations set revoked_at = ${now}
    where org_id = ${orgId} and invited_by_membership_id = ${membershipId}
      and role <> all (${allowed}::text[]) and accepted_at is null and revoked_at is null`
}

export function peopleRoutes({ sql, verifyToken, now }: AppDeps) {
  const routes = new Hono<AuthEnv>()
  const signedIn = requireUser(verifyToken)

  routes.patch('/orgs/:orgId/members/:id/role', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    const { role } = await readBody(c, z.strictObject({ role: roleSchema }))
    await asMember(sql, orgId, c.get('userId'), async (tx, actor) => {
      await findTarget(tx, actor.role, 'people.changeRole', orgId, id)
      await tx`update memberships set role = ${role} where org_id = ${orgId} and id = ${id}`
      await revokeSent(tx, orgId, id, role, now())
    })
    return c.body(null, 204)
  })

  routes.post('/orgs/:orgId/members/:id/deactivate', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    await asMember(sql, orgId, c.get('userId'), async (tx, actor) => {
      const target = await findTarget(tx, actor.role, 'people.deactivate', orgId, id)
      await tx`update memberships set status = 'deactivated' where org_id = ${orgId} and id = ${id}`
      await revokeSent(tx, orgId, id, null, now())
      // Otherwise they could come straight back with one they had not used.
      await tx`update invitations set revoked_at = ${now()}
        where org_id = ${orgId} and accepted_at is null and revoked_at is null
          and lower(email) in (lower(${target.email}), lower(${target.profile_email}))`
    })
    return c.body(null, 204)
  })

  return routes
}
