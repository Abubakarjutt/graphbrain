import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { can, type Role } from '@graphbrain/domain'
import { Hono } from 'hono'
import type { Sql, TransactionSql } from 'postgres'
import { z } from 'zod'
import type { AppDeps } from '../app'
import { requireUser, type AuthEnv } from '../auth'
import { asOwnerFor } from '../db'
import { ApiError, forbidden, notFound, unauthorized } from '../errors'
import { invitationMessage } from '../mail'
import { asMember, isUuid, readBody, roleSchema } from '../request'

const LIFETIME_MS = 7 * 24 * 3600_000

const newInvitation = z.strictObject({
  email: z.string().trim().max(254).pipe(z.email({ error: 'Enter one email address.' })),
  role: roleSchema,
  departmentId: z.uuid().optional(),
})

type Invitation = {
  id: string
  org_id: string
  org_name: string
  email: string
  role: Role
  department_id: string | null
  invited_by_membership_id: string | null
  expires_at: Date
  accepted_at: Date | null
  revoked_at: Date | null
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

function stateOf(invitation: Invitation, now: Date) {
  if (invitation.accepted_at) return 'accepted'
  if (invitation.revoked_at) return 'revoked'
  return now >= invitation.expires_at ? 'expired' : 'pending'
}

const alreadyAccepted = () =>
  new ApiError(410, 'already_accepted', 'This invitation has already been used.')

const refusals = {
  accepted: alreadyAccepted,
  revoked: () => new ApiError(410, 'revoked', 'This invitation was withdrawn.'),
  expired: () => new ApiError(410, 'expired', 'This invitation has expired. Ask for a new one.'),
}

async function findByToken(db: Sql | TransactionSql, token: string): Promise<Invitation> {
  const [row] = await db<Invitation[]>`
    select i.id, i.org_id, o.name as org_name, i.email, i.role, i.department_id,
      i.invited_by_membership_id, i.expires_at, i.accepted_at, i.revoked_at
    from invitations i join orgs o on o.id = i.org_id
    where i.token_hash = ${hash(token)}`
  if (!row) throw new ApiError(404, 'invalid_invite', 'This invitation link is not valid.')
  return row
}

/** The user must own the invited address. */
async function checkEmail(tx: TransactionSql, userId: string, invited: string) {
  // From Supabase's own table: the token can be an hour old, and its
  // email_verified sits in user_metadata, which users can edit themselves.
  const [user] = await tx<{ email: string | null; confirmed: boolean }[]>`
    select email, email_confirmed_at is not null as confirmed from auth.users where id = ${userId}`
  if (!user) throw unauthorized()
  if (user.email?.toLowerCase() !== invited.toLowerCase()) {
    throw new ApiError(403, 'email_mismatch', 'This invitation is for another email address.')
  }
  if (!user.confirmed) {
    throw new ApiError(403, 'email_unverified', 'Confirm your email address first.')
  }
}

/**
 * Makes the user an active member and returns their membership id. An invitation
 * is only as good as its sender's rights now, so they are checked again here.
 */
async function join(tx: TransactionSql, invitation: Invitation, userId: string): Promise<string> {
  const { org_id: orgId, role } = invitation
  const [existing] = await tx<{ id: string; role: Role; status: string; outdated: boolean }[]>`
    select m.id, m.role, m.status, i.created_at <= m.deactivated_at as outdated
    from memberships m join invitations i on i.id = ${invitation.id}
    where m.org_id = ${orgId} and m.user_id = ${userId}`
  // An active member gains nothing but the department, and keeps their role.
  if (existing?.status === 'active') return existing.id

  const [inviter] = await tx<{ role: Role }[]>`select role from memberships
    where org_id = ${orgId} and id = ${invitation.invited_by_membership_id} and status = 'active'`
  if (!inviter || !can(inviter.role, 'people.invite', { role })) throw refusals.revoked()

  if (!existing) {
    const id = randomUUID()
    await tx`insert into memberships (id, org_id, user_id, role)
      values (${id}, ${orgId}, ${userId}, ${role})`
    return id
  }
  if (existing.outdated) throw refusals.revoked()
  if (!can(inviter.role, 'people.deactivate', { role: existing.role })) {
    throw forbidden('Ask an admin of this company to invite you again.')
  }
  // They come back with the role and department of the invitation only.
  await tx`update memberships set status = 'active', role = ${role}, can_manage_projects = false
    where id = ${existing.id}`
  await tx`delete from department_members where org_id = ${orgId} and membership_id = ${existing.id}`
  return existing.id
}

export function invitationRoutes({ sql, verifyToken, sendMail, now, appUrl }: AppDeps) {
  const routes = new Hono<AuthEnv>()
  const signedIn = requireUser(verifyToken)

  routes.post('/orgs/:orgId/invitations', signedIn, async (c) => {
    const { orgId } = c.req.param()
    const userId = c.get('userId')
    const { email, role, departmentId = null } = await readBody(c, newInvitation)
    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(now().getTime() + LIFETIME_MS)

    const { id, orgName } = await asMember(sql, orgId, userId, async (tx, actor) => {
      if (!can(actor.role, 'people.invite', { role })) throw forbidden()
      if (departmentId) {
        const [department] = await tx`select archived_at from departments
          where org_id = ${orgId} and id = ${departmentId}`
        if (!department) throw notFound()
        if (department.archived_at) {
          throw new ApiError(409, 'archived', 'This department is archived.')
        }
      }
      const [row] = await tx<{ id: string; orgName: string }[]>`
        insert into invitations
          (org_id, email, role, department_id, invited_by_membership_id, token_hash, expires_at)
        values (${orgId}, ${email}, ${role}, ${departmentId}, ${actor.id}, ${hash(token)}, ${expiresAt})
        returning id, (select name from orgs where id = ${orgId}) as "orgName"`
      return row!
    })

    // After the commit: a slow mail server must not hold the company lock.
    try {
      await sendMail(invitationMessage({ to: email, orgName, url: `${appUrl}/invite/${token}` }))
    } catch (error) {
      console.error('Cannot send an invitation:', error)
      // Nobody has the link, so do not leave it looking as if it were on its way.
      // It may have arrived and been used all the same, hence the conditions.
      await asOwnerFor(sql, userId, async (tx) => {
        await tx`select lock_org(${orgId})`
        await tx`update invitations set revoked_at = ${now()}
          where id = ${id} and accepted_at is null and revoked_at is null`
      })
      throw new ApiError(503, 'mail_failed', 'The invitation could not be sent. Try again.')
    }
    return c.json({ id, expiresAt: expiresAt.toISOString() }, 201)
  })

  routes.delete('/orgs/:orgId/invitations/:id', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    await asMember(sql, orgId, c.get('userId'), async (tx, actor) => {
      // Before looking, so that others learn nothing about which ids exist.
      if (!can(actor.role, 'people.invite')) throw forbidden()
      if (!isUuid(id)) throw notFound()
      const [invitation] = await tx<{ role: Role; accepted_at: Date | null }[]>`
        select role, accepted_at from invitations where org_id = ${orgId} and id = ${id}`
      if (!invitation) throw notFound()
      if (!can(actor.role, 'people.invite', { role: invitation.role })) throw forbidden()
      if (invitation.accepted_at) throw alreadyAccepted()
      await tx`update invitations set revoked_at = ${now()} where id = ${id} and revoked_at is null`
    })
    return c.body(null, 204)
  })

  routes.get('/invitations/:token', async (c) => {
    c.header('cache-control', 'no-store')
    const invitation = await findByToken(sql, c.req.param('token'))
    return c.json({
      orgName: invitation.org_name,
      email: invitation.email,
      role: invitation.role,
      state: stateOf(invitation, now()),
    })
  })

  routes.post('/invitations/:token/accept', signedIn, async (c) => {
    const token = c.req.param('token')
    const userId = c.get('userId')
    const orgId = await asOwnerFor(sql, userId, async (tx) => {
      const { org_id } = await findByToken(tx, token)
      await tx`select lock_org(${org_id})`
      // Read again: whoever held the lock may have used or revoked it.
      const invitation = await findByToken(tx, token)
      const state = stateOf(invitation, now())
      if (state !== 'pending') throw refusals[state]()
      await checkEmail(tx, userId, invitation.email)

      const membershipId = await join(tx, invitation, userId)
      // Skips a department that was archived after the invitation was sent.
      await tx`insert into department_members (id, org_id, department_id, membership_id)
        select ${randomUUID()}, org_id, id, ${membershipId} from departments
        where org_id = ${org_id} and id = ${invitation.department_id} and archived_at is null
        on conflict (org_id, department_id, membership_id) do nothing`
      await tx`update invitations set accepted_at = ${now()} where id = ${invitation.id}`
      return org_id
    })
    return c.json({ orgId })
  })

  return routes
}
