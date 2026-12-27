import { randomUUID } from 'node:crypto'
import type { Role } from '@graphbrain/domain'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  addDepartment,
  addMember,
  APP_URL,
  membership,
  overlap,
  testApp,
  linkIn,
  type Person,
} from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'

afterAll(() => sql.end())

const DAY = 24 * 3600_000
let t: ReturnType<typeof testApp>
let orgId: string
let admin: Person
beforeEach(async () => {
  t = testApp()
  const user = await createUser(uniqueEmail('admin'))
  const org = await createOrg(user.id)
  orgId = org.orgId
  admin = { ...user, membershipId: org.membershipId }
})

const send = (by: Person, body: unknown, org = orgId) =>
  t.call('POST', `/orgs/${org}/invitations`, by.token, body)
const revoke = (by: Person, id: string, org = orgId) =>
  t.call('DELETE', `/orgs/${org}/invitations/${id}`, by.token)
const show = (token: string) => t.call('GET', `/invitations/${token}`)
const accept = (token: string, by: { token: string }) =>
  t.call('POST', `/invitations/${token}/accept`, by.token)

/** Invites and returns the invitation's id and the token from its mail. */
async function invite(email: string, role: Role = 'member', extra: object = {}, by = admin) {
  const res = await send(by, { email, role, ...extra })
  expect(res.status).toBe(201)
  return { id: res.body.id as string, token: linkIn(t.sent.at(-1)!).split('/').at(-1)! }
}

const membersOf = async (userId: string) => [
  ...(await sql`select id, role, status from memberships where org_id = ${orgId} and user_id = ${userId}`),
]
const linksOf = async (userId: string) =>
  (
    await sql`select dm.department_id from department_members dm
      join memberships m on m.id = dm.membership_id
      where m.org_id = ${orgId} and m.user_id = ${userId}`
  ).map((row) => row.department_id)

const code = (status: number, name: string) => ({ status, body: { code: name } })

describe('POST /orgs/:orgId/invitations', () => {
  it('stores the invitation and mails the link', async () => {
    const email = uniqueEmail()
    const res = await send(admin, { email, role: 'finance' })
    expect(res).toEqual({
      status: 201,
      body: { id: expect.any(String), expiresAt: new Date(t.clock.now.getTime() + 7 * DAY).toISOString() },
    })
    expect(t.sent).toEqual([
      { to: email, subject: 'Join Test company on Graphbrain', text: expect.any(String) },
    ])
    expect(linkIn(t.sent[0]!)).toMatch(/\/invite\/[\w-]{43}$/)
    expect(linkIn(t.sent[0]!).startsWith(`${APP_URL}/invite/`)).toBe(true)
  })

  it('keeps only a hash of the token, and never returns it to the sender', async () => {
    const res = await send(admin, { email: uniqueEmail(), role: 'member' })
    const token = linkIn(t.sent[0]!).split('/').at(-1)!
    expect(JSON.stringify(res.body)).not.toContain(token)
    const [row] = await sql`select to_jsonb(i)::text as json from invitations i where id = ${res.body.id}`
    expect(row!.json).not.toContain(token)
    const events = await sql`select to_jsonb(e)::text as json from audit_events e where entity_id = ${res.body.id}`
    expect(events).toHaveLength(1)
    expect(events[0]!.json).not.toContain(token)
    expect(events[0]!.json).not.toContain('token_hash')
  })

  it('lets HR invite anyone but admins', async () => {
    const hr = await addMember(orgId, 'hr')
    for (const role of ['hr', 'finance', 'member', 'guest']) {
      expect((await send(hr, { email: uniqueEmail(), role })).status, role).toBe(201)
    }
    const before = t.sent.length
    expect(await send(hr, { email: uniqueEmail(), role: 'admin' })).toMatchObject(code(403, 'forbidden'))
    expect(t.sent).toHaveLength(before)
    expect((await send(admin, { email: uniqueEmail(), role: 'admin' })).status).toBe(201)
  })

  it.each(['finance', 'member', 'guest'] as const)('is forbidden to %s', async (role) => {
    const actor = await addMember(orgId, role)
    const res = await send(actor, { email: uniqueEmail(), role: 'guest' })
    expect(res).toMatchObject(code(403, 'forbidden'))
  })

  it('is forbidden to a deactivated admin and to an admin of another company', async () => {
    const former = await addMember(orgId, 'admin', 'deactivated')
    const outsider = await createUser(uniqueEmail('outsider'))
    const { membershipId } = await createOrg(outsider.id)
    for (const actor of [former, { ...outsider, membershipId }]) {
      const res = await send(actor, { email: uniqueEmail(), role: 'member' })
      expect(res).toMatchObject(code(403, 'forbidden'))
    }
  })

  it('refuses a department of another company like an unknown one', async () => {
    const other = await createOrg((await createUser(uniqueEmail())).id)
    const foreign = await addDepartment(other.orgId)
    const results = []
    for (const departmentId of [foreign, randomUUID()]) {
      results.push(await send(admin, { email: uniqueEmail(), role: 'member', departmentId }))
    }
    expect(results[0]).toMatchObject(code(404, 'not_found'))
    expect(results[1]).toEqual(results[0])
    expect(t.sent).toEqual([])
  })

  it('refuses an archived department', async () => {
    const departmentId = await addDepartment(orgId)
    await sql`update departments set archived_at = now() where id = ${departmentId}`
    const res = await send(admin, { email: uniqueEmail(), role: 'member', departmentId })
    expect(res).toMatchObject(code(409, 'archived'))
  })

  it.each([
    { email: 'nobody', role: 'member' },
    { email: 'a@example.com, b@example.com', role: 'member' },
    { email: 'a@example.com\r\nBcc: b@example.com', role: 'member' },
    { email: 'a@example.com', role: 'owner' },
    { email: 'a@example.com', role: 'member', departmentId: 'x' },
    { email: 'a@example.com', role: 'member', expiresAt: '2099-01-01' },
  ])('refuses %j', async (body) => {
    expect(await send(admin, body)).toMatchObject(code(400, 'invalid'))
    expect(t.sent).toEqual([])
  })

  it('leaves no usable invitation when the mail cannot be sent', async () => {
    let url = ''
    t = testApp({
      sendMail: async (mail) => {
        url = linkIn(mail)
        throw new Error('smtp down')
      },
    })
    const res = await send(admin, { email: uniqueEmail(), role: 'member' })
    expect(res).toMatchObject(code(503, 'mail_failed'))
    expect((await show(url.split('/').at(-1)!)).body.state).toBe('revoked')
  })
})

describe('a mail failure', () => {
  it('leaves an invitation alone that was accepted meanwhile', async () => {
    // The server reports an error although the mail arrived.
    const user = await createUser(uniqueEmail())
    t = testApp({
      sendMail: async (mail) => {
        expect((await accept(linkIn(mail).split('/').at(-1)!, user)).status).toBe(200)
        throw new Error('smtp timeout')
      },
    })
    expect(await send(admin, { email: user.email, role: 'member' })).toMatchObject(
      code(503, 'mail_failed'),
    )
    const [row] = await sql`select accepted_at, revoked_at from invitations
      where org_id = ${orgId} and email = ${user.email}`
    expect(row).toEqual({ accepted_at: expect.any(Date), revoked_at: null })
  })
})

describe('GET /invitations/:token', () => {
  it('shows each state without signing in', async () => {
    const user = await createUser(uniqueEmail())
    const { id, token } = await invite(user.email, 'guest')
    const shown = { orgName: 'Test company', email: user.email, role: 'guest' }
    expect(await show(token)).toEqual({ status: 200, body: { ...shown, state: 'pending' } })

    await revoke(admin, id)
    expect((await show(token)).body).toEqual({ ...shown, state: 'revoked' })

    const second = await invite(user.email, 'guest')
    await accept(second.token, user)
    expect((await show(second.token)).body).toEqual({ ...shown, state: 'accepted' })
  })

  it('answers an unknown token', async () => {
    expect(await show('nonsense')).toMatchObject(code(404, 'invalid_invite'))
  })

  it('is not cached', async () => {
    const res = await t.app.request('/invitations/nonsense')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})

describe('expiry', () => {
  it('comes at exactly 7 days', async () => {
    const user = await createUser(uniqueEmail())
    const { token } = await invite(user.email)
    const sentAt = t.clock.now.getTime()
    t.clock.now = new Date(sentAt + 7 * DAY)
    expect((await show(token)).body.state).toBe('expired')
    expect(await accept(token, user)).toMatchObject(code(410, 'expired'))
    expect(await membersOf(user.id)).toEqual([])
    t.clock.now = new Date(sentAt + 7 * DAY - 1)
    expect((await show(token)).body.state).toBe('pending')
    expect(await accept(token, user)).toEqual({ status: 200, body: { orgId } })
  })
})

describe('DELETE /orgs/:orgId/invitations/:id', () => {
  it('revokes, and again without an error', async () => {
    const user = await createUser(uniqueEmail())
    const { id, token } = await invite(user.email)
    expect(await revoke(admin, id)).toEqual({ status: 204, body: null })
    expect((await revoke(admin, id)).status).toBe(204)
    expect(await accept(token, user)).toMatchObject(code(410, 'revoked'))
    expect(await membersOf(user.id)).toEqual([])
  })

  it('lets HR revoke anyone but admins', async () => {
    const hr = await addMember(orgId, 'hr')
    const member = await invite(uniqueEmail(), 'member')
    const boss = await invite(uniqueEmail(), 'admin')
    expect((await revoke(hr, member.id)).status).toBe(204)
    expect(await revoke(hr, boss.id)).toMatchObject(code(403, 'forbidden'))
    expect((await show(boss.token)).body.state).toBe('pending')
  })

  it('is forbidden to a member, and to another company', async () => {
    const { id, token } = await invite(uniqueEmail())
    const member = await addMember(orgId, 'member')
    expect(await revoke(member, id)).toMatchObject(code(403, 'forbidden'))
    const outsider = await createUser(uniqueEmail('outsider'))
    const other = await createOrg(outsider.id)
    const person = { ...outsider, membershipId: other.membershipId }
    expect(await revoke(person, id)).toMatchObject(code(403, 'forbidden'))
    expect(await revoke(person, id, other.orgId)).toMatchObject(code(404, 'not_found'))
    expect((await show(token)).body.state).toBe('pending')
  })

  it('refuses an accepted invitation and unknown ids', async () => {
    const user = await createUser(uniqueEmail())
    const { id, token } = await invite(user.email)
    await accept(token, user)
    expect(await revoke(admin, id)).toMatchObject(code(410, 'already_accepted'))
    for (const unknown of [randomUUID(), 'x']) {
      expect(await revoke(admin, unknown)).toMatchObject(code(404, 'not_found'))
    }
  })
})

describe('POST /invitations/:token/accept', () => {
  it('adds the person with the invited role and department', async () => {
    const user = await createUser(uniqueEmail())
    const departmentId = await addDepartment(orgId)
    const { token } = await invite(user.email, 'finance', { departmentId })
    expect(await accept(token, user)).toEqual({ status: 200, body: { orgId } })
    expect(await membersOf(user.id)).toEqual([
      { id: expect.any(String), role: 'finance', status: 'active' },
    ])
    expect(await linksOf(user.id)).toEqual([departmentId])
    expect(await accept(token, user)).toMatchObject(code(410, 'already_accepted'))
  })

  it('ignores letter case in the email', async () => {
    const tag = randomUUID()
    const user = await createUser(`sara-${tag}@acme.com`)
    const { token } = await invite(`Sara-${tag}@Acme.com`)
    expect((await accept(token, user)).status).toBe(200)
  })

  it('refuses another email and an unknown token', async () => {
    const { token } = await invite(uniqueEmail())
    const user = await createUser(uniqueEmail())
    expect(await accept(token, user)).toMatchObject(code(403, 'email_mismatch'))
    expect(await accept('nonsense', user)).toMatchObject(code(404, 'invalid_invite'))
    expect(await membersOf(user.id)).toEqual([])
    expect((await show(token)).body.state).toBe('pending')
  })

  it('uses the email Supabase holds now, not the one in the token', async () => {
    const old = uniqueEmail('old')
    const user = await createUser(old)
    const { token } = await invite(old)
    await sql`update auth.users set email = ${uniqueEmail('new')} where id = ${user.id}`
    expect(await accept(token, user)).toMatchObject(code(403, 'email_mismatch'))
  })

  it('refuses an unconfirmed email, whatever the user claims about it', async () => {
    const user = await createUser(uniqueEmail(), { email_verified: true })
    const { token } = await invite(user.email)
    await sql`update auth.users set email_confirmed_at = null where id = ${user.id}`
    expect(await accept(token, user)).toMatchObject(code(403, 'email_unverified'))
    expect(await membersOf(user.id)).toEqual([])
  })

  it('never changes the role of an active member, but adds the department', async () => {
    const member = await addMember(orgId, 'member')
    const departmentId = await addDepartment(orgId)
    const up = await invite(member.email, 'admin', { departmentId })
    expect((await accept(up.token, member)).status).toBe(200)
    const down = await invite(admin.email, 'guest')
    expect((await accept(down.token, admin)).status).toBe(200)
    expect(await membership(member.membershipId)).toEqual({ role: 'member', status: 'active' })
    expect(await membership(admin.membershipId)).toEqual({ role: 'admin', status: 'active' })
    expect(await linksOf(member.id)).toEqual([departmentId])
  })

  it('accepts when the person already belongs to the department', async () => {
    const member = await addMember(orgId, 'member')
    const departmentId = await addDepartment(orgId)
    for (let i = 0; i < 2; i++) {
      const { token } = await invite(member.email, 'member', { departmentId })
      expect((await accept(token, member)).status).toBe(200)
    }
    expect(await linksOf(member.id)).toEqual([departmentId])
  })

  it('skips a department archived since', async () => {
    const user = await createUser(uniqueEmail())
    const departmentId = await addDepartment(orgId)
    const { token } = await invite(user.email, 'member', { departmentId })
    await sql`update departments set archived_at = now() where id = ${departmentId}`
    expect((await accept(token, user)).status).toBe(200)
    expect(await linksOf(user.id)).toEqual([])
  })

  it('reactivates a former member with the invited role', async () => {
    const hr = await addMember(orgId, 'hr')
    const former = await addMember(orgId, 'finance', 'deactivated')
    const { token } = await invite(former.email, 'guest', {}, hr)
    expect((await accept(token, former)).status).toBe(200)
    expect(await membersOf(former.id)).toEqual([
      { id: former.membershipId, role: 'guest', status: 'active' },
    ])
  })

  it('does not bring back the permission to manage projects', async () => {
    const former = await addMember(orgId, 'member')
    await sql`update memberships set can_manage_projects = true where id = ${former.membershipId}`
    await sql`update memberships set status = 'deactivated' where id = ${former.membershipId}`
    const { token } = await invite(former.email, 'member')
    expect((await accept(token, former)).status).toBe(200)
    const [row] = await sql`select status, can_manage_projects from memberships
      where id = ${former.membershipId}`
    expect(row).toEqual({ status: 'active', can_manage_projects: false })
  })

  it('reactivates a former admin for an admin but not for HR', async () => {
    const hr = await addMember(orgId, 'hr')
    const former = await addMember(orgId, 'admin', 'deactivated')
    const byHr = await invite(former.email, 'member', {}, hr)
    expect(await accept(byHr.token, former)).toMatchObject(code(403, 'forbidden'))
    expect(await membership(former.membershipId)).toEqual({ role: 'admin', status: 'deactivated' })
    expect((await show(byHr.token)).body.state).toBe('pending')

    const byAdmin = await invite(former.email, 'member')
    expect((await accept(byAdmin.token, former)).status).toBe(200)
    expect(await membership(former.membershipId)).toEqual({ role: 'member', status: 'active' })
  })

  // Changed directly in the database, so only the check on accept can refuse.
  describe('when the inviter lost their rights and the invitation is still pending', () => {
    let inviter: Person
    beforeEach(async () => {
      inviter = await addMember(orgId, 'admin')
    })
    const demote = () =>
      sql`update memberships set role = 'hr' where id = ${inviter.membershipId}`

    it('refuses a new admin invited by somebody who is now HR, but not a member', async () => {
      const [boss, member] = [await createUser(uniqueEmail()), await createUser(uniqueEmail())]
      const forBoss = await invite(boss.email, 'admin', {}, inviter)
      const forMember = await invite(member.email, 'member', {}, inviter)
      await demote()
      expect(await accept(forBoss.token, boss)).toMatchObject(code(410, 'revoked'))
      expect(await membersOf(boss.id)).toEqual([])
      expect((await accept(forMember.token, member)).status).toBe(200)
    })

    it('refuses to revive anyone as admin for somebody who is now HR', async () => {
      const former = await addMember(orgId, 'member', 'deactivated')
      const { token } = await invite(former.email, 'admin', {}, inviter)
      await demote()
      expect(await accept(token, former)).toMatchObject(code(410, 'revoked'))
      expect(await membership(former.membershipId)).toEqual({ role: 'member', status: 'deactivated' })
    })

    it('refuses everyone invited by a deactivated or unknown inviter', async () => {
      const user = await createUser(uniqueEmail())
      const former = await addMember(orgId, 'member', 'deactivated')
      const first = await invite(user.email, 'guest', {}, inviter)
      const second = await invite(former.email, 'guest', {}, inviter)
      const unknown = await invite(user.email, 'guest')
      await sql`update memberships set status = 'deactivated' where id = ${inviter.membershipId}`
      await sql`update invitations set invited_by_membership_id = null where id = ${unknown.id}`
      expect(await accept(first.token, user)).toMatchObject(code(410, 'revoked'))
      expect(await accept(second.token, former)).toMatchObject(code(410, 'revoked'))
      expect(await accept(unknown.token, user)).toMatchObject(code(410, 'revoked'))
      expect(await membersOf(user.id)).toEqual([])
      expect(await membership(former.membershipId)).toMatchObject({ status: 'deactivated' })
    })
  })

  it('does not let a former admin return through their second address', async () => {
    const second = await addMember(orgId, 'admin')
    const alias = await createUser(uniqueEmail('alias'))
    const { token } = await invite(alias.email, 'admin', {}, second)
    await t.call('POST', `/orgs/${orgId}/members/${second.membershipId}/deactivate`, admin.token)
    expect((await show(token)).body.state).toBe('revoked')
    expect(await accept(token, alias)).toMatchObject(code(410, 'revoked'))
    expect(await membersOf(alias.id)).toEqual([])
  })

  it('does not revive anyone on an invitation from before their deactivation', async () => {
    const member = await addMember(orgId, 'member')
    const newEmail = uniqueEmail('new')
    const old = await invite(newEmail)
    await t.call('POST', `/orgs/${orgId}/members/${member.membershipId}/deactivate`, admin.token)
    // The invitation was for an address nobody could link to them at that time.
    await sql`update auth.users set email = ${newEmail} where id = ${member.id}`
    expect(await accept(old.token, member)).toMatchObject(code(410, 'revoked'))
    expect(await membership(member.membershipId)).toMatchObject({ status: 'deactivated' })
    const fresh = await invite(newEmail)
    expect((await accept(fresh.token, member)).status).toBe(200)
  })

  it('drops the old departments of a revived person', async () => {
    const former = await addMember(orgId, 'member')
    const [before, after] = [await addDepartment(orgId), await addDepartment(orgId)]
    await sql`insert into department_members (id, org_id, department_id, membership_id)
      values (${randomUUID()}, ${orgId}, ${before}, ${former.membershipId})`
    await t.call('POST', `/orgs/${orgId}/members/${former.membershipId}/deactivate`, admin.token)
    const { token } = await invite(former.email, 'guest', { departmentId: after })
    expect((await accept(token, former)).status).toBe(200)
    expect(await linksOf(former.id)).toEqual([after])
  })

  it('does not let a deactivated person return on an older invitation', async () => {
    const user = await createUser(uniqueEmail())
    const [first, spare] = [await invite(user.email), await invite(user.email.toUpperCase())]
    const bystander = await invite(uniqueEmail())
    await accept(first.token, user)
    const [member] = await membersOf(user.id)
    await t.call('POST', `/orgs/${orgId}/members/${member!.id}/deactivate`, admin.token)
    expect(await accept(spare.token, user)).toMatchObject(code(410, 'revoked'))
    expect(await membership(member!.id)).toMatchObject({ status: 'deactivated' })
    expect((await show(bystander.token)).body.state).toBe('pending')
  })

  it.each(['one invitation', 'two invitations'])(
    'adds one membership when accepting %s twice at once',
    async (which) => {
      const user = await createUser(uniqueEmail())
      const departmentId = await addDepartment(orgId)
      const first = await invite(user.email, 'member', { departmentId })
      const second =
        which === 'two invitations' ? await invite(user.email, 'hr', { departmentId }) : first
      const results = await overlap(orgId, 2, () =>
        Promise.all([accept(first.token, user), accept(second.token, user)]),
      )
      expect(results.map((r) => r.status).sort()).toEqual(first === second ? [200, 410] : [200, 200])
      expect(await membersOf(user.id)).toHaveLength(1)
      expect(await linksOf(user.id)).toEqual([departmentId])
    },
  )
})
