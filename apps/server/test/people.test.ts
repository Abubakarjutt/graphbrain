import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { addMember, membership, overlap, testApp, type Person } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'

afterAll(() => sql.end())

const { call } = testApp()
let orgId: string
let admin: Person
beforeEach(async () => {
  const user = await createUser(uniqueEmail('admin'))
  const org = await createOrg(user.id)
  orgId = org.orgId
  admin = { ...user, membershipId: org.membershipId }
})

const setRole = (by: Person, id: string, role: unknown, org = orgId) =>
  call('PATCH', `/orgs/${org}/members/${id}/role`, by.token, { role })
const deactivate = (by: Person, id: string, org = orgId) =>
  call('POST', `/orgs/${org}/members/${id}/deactivate`, by.token)

const done = { status: 204, body: null }
const forbidden = { status: 403, body: { code: 'forbidden' } }
const notFound = { status: 404, body: { code: 'not_found' } }
const lastAdmin = { status: 409, body: { code: 'last_admin' } }

describe('PATCH /orgs/:orgId/members/:id/role', () => {
  it('lets an admin change a role, recorded as their action', async () => {
    const member = await addMember(orgId, 'member')
    expect(await setRole(admin, member.membershipId, 'hr')).toEqual(done)
    expect(await membership(member.membershipId)).toEqual({ role: 'hr', status: 'active' })
    const [event] = await sql`select actor_id, after ->> 'role' as role from audit_events
      where entity_id = ${member.membershipId} and action = 'update'`
    expect(event).toEqual({ actor_id: admin.id, role: 'hr' })
  })

  it.each(['hr', 'finance', 'member', 'guest'] as const)('is forbidden to %s', async (role) => {
    const actor = await addMember(orgId, role)
    expect(await setRole(actor, actor.membershipId, 'admin')).toMatchObject(forbidden)
    expect(await membership(actor.membershipId)).toEqual({ role, status: 'active' })
  })

  it('keeps the last admin', async () => {
    expect(await setRole(admin, admin.membershipId, 'member')).toMatchObject(lastAdmin)
    expect(await membership(admin.membershipId)).toEqual({ role: 'admin', status: 'active' })
  })

  it('refuses an unknown role', async () => {
    const res = await setRole(admin, admin.membershipId, 'owner')
    expect(res).toMatchObject({ status: 400, body: { code: 'invalid' } })
  })
})

describe('POST /orgs/:orgId/members/:id/deactivate', () => {
  it('lets an admin deactivate anyone, and again without an error', async () => {
    const second = await addMember(orgId, 'admin')
    expect(await deactivate(admin, second.membershipId)).toEqual(done)
    expect(await deactivate(admin, second.membershipId)).toEqual(done)
    expect(await membership(second.membershipId)).toEqual({ role: 'admin', status: 'deactivated' })
  })

  it('lets HR deactivate anyone but admins', async () => {
    const hr = await addMember(orgId, 'hr')
    for (const role of ['hr', 'finance', 'member', 'guest'] as const) {
      const target = await addMember(orgId, role)
      expect(await deactivate(hr, target.membershipId), role).toEqual(done)
    }
    expect(await deactivate(hr, admin.membershipId)).toMatchObject(forbidden)
    expect(await membership(admin.membershipId)).toEqual({ role: 'admin', status: 'active' })
  })

  it.each(['finance', 'member', 'guest'] as const)('is forbidden to %s', async (role) => {
    const actor = await addMember(orgId, role)
    const target = await addMember(orgId, 'member')
    expect(await deactivate(actor, target.membershipId)).toMatchObject(forbidden)
  })

  it('keeps the last admin', async () => {
    expect(await deactivate(admin, admin.membershipId)).toMatchObject(lastAdmin)
  })

  it('keeps one admin when two deactivate each other at once', async () => {
    const second = await addMember(orgId, 'admin')
    const results = await overlap(orgId, 2, () =>
      Promise.all([
        deactivate(admin, second.membershipId),
        deactivate(second, admin.membershipId),
      ]),
    )
    // The one who came second is no longer an active admin.
    expect(results.map((r) => r.status).sort()).toEqual([204, 403])
  })
})

describe("the sender's pending invitations", () => {
  const roles = ['admin', 'hr', 'finance', 'member', 'guest'] as const
  /** Has `sender` invite one person per role, applies `change`, and returns the roles still pending. */
  async function pendingAfter(sender: Person, change: () => Promise<{ status: number }>) {
    for (const role of roles) {
      const body = { email: uniqueEmail(), role }
      expect((await call('POST', `/orgs/${orgId}/invitations`, sender.token, body)).status).toBe(201)
    }
    // Somebody else's stay.
    const other = { email: uniqueEmail(), role: 'admin' }
    await call('POST', `/orgs/${orgId}/invitations`, admin.token, other)
    expect((await change()).status).toBe(204)
    const rows = await sql`select role, email from invitations
      where org_id = ${orgId} and revoked_at is null`
    expect(rows.some((row) => row.email === other.email)).toBe(true)
    return roles.filter((r) => rows.some((row) => row.role === r && row.email !== other.email))
  }

  it.each([
    ['admin', [...roles]],
    ['hr', ['hr', 'finance', 'member', 'guest']],
    ['member', []],
  ] as const)('after a change to %s, are only those they may still send', async (role, left) => {
    const sender = await addMember(orgId, 'admin')
    expect(await pendingAfter(sender, () => setRole(admin, sender.membershipId, role))).toEqual(left)
  })

  it('are all revoked by deactivation', async () => {
    const sender = await addMember(orgId, 'admin')
    expect(await pendingAfter(sender, () => deactivate(admin, sender.membershipId))).toEqual([])
  })
})

describe('both', () => {
  it('are forbidden to a deactivated admin', async () => {
    const former = await addMember(orgId, 'admin', 'deactivated')
    expect(await deactivate(former, admin.membershipId)).toMatchObject(forbidden)
    expect(await setRole(former, former.membershipId, 'admin')).toMatchObject(forbidden)
  })

  it('do not reach into another company', async () => {
    const outsider = await createUser(uniqueEmail('outsider'))
    const other = await createOrg(outsider.id)
    const person = { ...outsider, membershipId: other.membershipId }
    const member = await addMember(orgId, 'member')
    // Through this company's address, then through their own.
    expect(await setRole(person, member.membershipId, 'guest')).toMatchObject(forbidden)
    expect(await deactivate(person, member.membershipId)).toMatchObject(forbidden)
    expect(await setRole(person, member.membershipId, 'guest', other.orgId)).toMatchObject(notFound)
    expect(await deactivate(person, member.membershipId, other.orgId)).toMatchObject(notFound)
    expect(await membership(member.membershipId)).toEqual({ role: 'member', status: 'active' })
  })

  it('answer unknown and malformed ids', async () => {
    for (const id of [randomUUID(), 'x']) {
      expect(await deactivate(admin, id)).toMatchObject(notFound)
      expect(await setRole(admin, id, 'hr')).toMatchObject(notFound)
      expect(await deactivate(admin, admin.membershipId, id)).toMatchObject(forbidden)
    }
  })
})
