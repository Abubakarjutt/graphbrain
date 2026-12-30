import { randomUUID } from 'node:crypto'
import type { Role } from '@graphbrain/domain'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { addDepartment, addMember, testApp, type Person } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { syncAs, type Device } from './helpers/syncClient'

/*
 * Every cell of the table in section 5 of docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md,
 * for a person with a real device. What can be done offline is written on that device and goes
 * through the write API. The rest goes through its route. Then the device of the person and the
 * one of another admin must show the outcome.
 *
 * Copied from the spec by hand and not taken from `can`, which is what it checks. The same cells
 * for row-level security are in rls.test.ts. Other companies: "two companies" in streams.test.ts
 * and "another company" in sync.test.ts go through every table.
 */
const roles = ['admin', 'hr', 'finance', 'member', 'guest'] as const
const everybody = [...roles]
const notAdmin: Role[] = ['hr', 'finance', 'member', 'guest']
const spec: Record<
  Role,
  {
    directory: 'everybody' | 'people sharing a department'
    /** The roles that they can give, take or remove. */
    invites: Role[]
    changesRoles: boolean
    deactivates: Role[]
    structure: boolean
    settings: boolean
    audit: boolean
  }
> = {
  admin: {
    directory: 'everybody',
    invites: everybody,
    changesRoles: true,
    deactivates: everybody,
    structure: true,
    settings: true,
    audit: true,
  },
  hr: {
    directory: 'everybody',
    invites: notAdmin,
    changesRoles: false,
    deactivates: notAdmin,
    structure: true,
    settings: false,
    audit: false,
  },
  finance: {
    directory: 'everybody',
    invites: [],
    changesRoles: false,
    deactivates: [],
    structure: false,
    settings: false,
    audit: false,
  },
  member: {
    directory: 'everybody',
    invites: [],
    changesRoles: false,
    deactivates: [],
    structure: false,
    settings: false,
    audit: false,
  },
  guest: {
    directory: 'people sharing a department',
    invites: [],
    changesRoles: false,
    deactivates: [],
    structure: false,
    settings: false,
    audit: false,
  },
}

afterAll(() => sql.end())

const { call } = testApp()

describe.each(roles)('%s', (role) => {
  const can = spec[role]
  let orgId: string
  let founder: Person
  let actor: Person
  let colleague: Person // in the department of the actor
  let stranger: Person // in another one
  let shared: string
  let hidden: string
  /** The devices of the actor and of the founder, who is an admin and sees everything. */
  let own: Device
  let admins: Device

  beforeAll(async () => {
    const user = await createUser(uniqueEmail('founder'))
    const org = await createOrg(user.id)
    orgId = org.orgId
    founder = { ...user, membershipId: org.membershipId }
    actor = await addMember(orgId, role)
    colleague = await addMember(orgId, 'member')
    stranger = await addMember(orgId, 'member')
    shared = await addDepartment(orgId)
    hidden = await addDepartment(orgId)
    for (const [department, person] of [
      [shared, actor],
      [shared, colleague],
      [hidden, stranger],
    ] as const) {
      await sql`insert into department_members (id, org_id, department_id, membership_id)
        values (${randomUUID()}, ${orgId}, ${department}, ${person.membershipId})`
    }
    ;[own, admins] = await Promise.all([syncAs(actor), syncAs(founder)])
    await synced()
  }, 60_000)
  afterAll(() => Promise.all([own?.close(), admins?.close()]))

  const synced = () => Promise.all([own.waitForSync(), admins.waitForSync()])
  const row = async (device: Device, table: string, id: string) =>
    (await device.rows(table)).find((one) => one.id === id)

  /**
   * Makes the changes on the actor's device while it is offline, each in a transaction of its own,
   * and returns why the server refused some. The devices have the outcome then.
   */
  async function offline(...changes: [statement: string, values: unknown[]][]) {
    const known = new Set((await own.rows('write_rejections')).map((one) => one.id))
    await own.goOffline()
    for (const [statement, values] of changes) await own.execute(statement, values)
    await own.goOnline()
    await vi.waitFor(
      async () => {
        const [{ count }] = (await sql`select count(*)::int from applied_transactions
          where user_id = ${actor.id}`) as unknown as [{ count: number }]
        expect(count).toBe(sent + changes.length)
      },
      { timeout: 20_000, interval: 100 },
    )
    sent += changes.length
    await synced()
    const refusals = (await own.rows('write_rejections')).filter((one) => !known.has(one.id))
    return refusals.map((one) => one.reason_code)
  }
  let sent = 0

  it(`sees ${can.directory} in the people directory`, async () => {
    const all = [founder, actor, colleague, stranger]
    const visible = can.directory === 'everybody' ? all : [actor, colleague]
    expect((await own.rows('memberships')).map((one) => one.id).sort()).toEqual(
      visible.map((one) => one.membershipId).sort(),
    )
    expect((await own.rows('departments')).map((one) => one.id).sort()).toEqual(
      (can.directory === 'everybody' ? [shared, hidden] : [shared]).sort(),
    )
  })

  it('edits their own profile, and no other', async () => {
    const name = `Name ${randomUUID()}`
    expect(await offline(['update profiles set full_name = ? where id = ?', [name, actor.id]])).toEqual([])
    expect(await row(own, 'profiles', actor.id)).toMatchObject({ full_name: name })
    expect(await row(admins, 'memberships', actor.membershipId)).toMatchObject({ full_name: name })

    // Nobody receives the profile of a colleague, so only a made-up request can try.
    const ops = [{ op: 'PATCH', table: 'profiles', id: colleague.id, data: { full_name: 'Mine' } }]
    const body = { clientTxId: randomUUID(), ops }
    const answer = await call('POST', '/sync/transactions', actor.token, body, { 'x-client-schema': '1' })
    sent += 1
    expect(answer.body).toEqual({ applied: false, code: 'not_found' })
    await synced()
    expect((await row(admins, 'memberships', colleague.membershipId))!.full_name).not.toBe('Mine')
  }, 60_000)

  it.each(roles)(`${can.invites.length ? 'invites, if the table says so,' : 'does not invite'} %s`, async (invited) => {
    const email = uniqueEmail('invited')
    const answer = await call('POST', `/orgs/${orgId}/invitations`, actor.token, { email, role: invited })
    expect(answer.status).toBe(can.invites.includes(invited) ? 201 : 403)
    await synced()
    const pending = async (device: Device) => (await device.rows('invitations')).filter((one) => one.email === email)
    const expected = can.invites.includes(invited) ? [expect.objectContaining({ role: invited })] : []
    expect(await pending(admins)).toEqual(expected)
    expect(await pending(own)).toEqual(expected)
  })

  it(`${can.changesRoles ? 'changes' : 'does not change'} roles`, async () => {
    const target = await addMember(orgId, 'member')
    const path = `/orgs/${orgId}/members/${target.membershipId}/role`
    const answer = await call('PATCH', path, actor.token, { role: 'finance' })
    expect(answer.status).toBe(can.changesRoles ? 204 : 403)
    await synced()
    expect(await row(admins, 'memberships', target.membershipId)).toMatchObject({
      role: can.changesRoles ? 'finance' : 'member',
    })
  })

  it('cannot change a role or a status through the queue of the device', async () => {
    const id = actor.membershipId
    const other = role === 'admin' ? 'member' : 'admin'
    const refused = await offline(
      ['update memberships set role = ? where id = ?', [other, id]],
      ['update memberships set status = ? where id = ?', ['deactivated', colleague.membershipId]],
    )
    expect(refused).toEqual(['unknown_field', 'unknown_field'])
    for (const device of [own, admins]) {
      expect(await row(device, 'memberships', id)).toMatchObject({ role })
      expect(await row(device, 'memberships', colleague.membershipId)).toMatchObject({ status: 'active' })
    }
  })

  it.each(roles)(`${can.deactivates.length ? 'deactivates, if the table says so,' : 'does not deactivate'} %s`, async (theirs) => {
    const target = await addMember(orgId, theirs)
    const path = `/orgs/${orgId}/members/${target.membershipId}/deactivate`
    const answer = await call('POST', path, actor.token)
    const allowed = can.deactivates.includes(theirs)
    expect(answer.status).toBe(allowed ? 204 : 403)
    await synced()
    expect(await row(admins, 'memberships', target.membershipId)).toMatchObject({
      status: allowed ? 'deactivated' : 'active',
    })
  })

  it(`${can.structure ? 'edits' : 'does not edit'} departments and line managers`, async () => {
    const [department, link] = [randomUUID(), randomUUID()]
    const { membershipId } = colleague
    const refused = await offline(
      ['insert into departments (id, org_id, name) values (?, ?, ?)', [department, orgId, 'Made offline']],
      ['update departments set name = ? where id = ?', ['Renamed', shared]],
      [
        'insert into department_members (id, org_id, department_id, membership_id) values (?, ?, ?, ?)',
        [link, orgId, department, membershipId],
      ],
      ['update memberships set manager_membership_id = ? where id = ?', [actor.membershipId, membershipId]],
      ['update memberships set title = ? where id = ?', ['Lead', membershipId]],
      ['delete from department_members where department_id = ? and membership_id = ?', [shared, membershipId]],
    )
    expect(refused).toEqual(can.structure ? [] : Array(6).fill('forbidden'))
    for (const device of [own, admins]) {
      const has = async (table: string, id: string) => Boolean(await row(device, table, id))
      expect(await has('departments', department)).toBe(can.structure)
      expect(await has('department_members', link)).toBe(can.structure)
      expect((await row(device, 'departments', shared))!.name).toBe(can.structure ? 'Renamed' : 'Design')
      expect(await row(device, 'memberships', membershipId)).toMatchObject(
        can.structure
          ? { manager_membership_id: actor.membershipId, title: 'Lead' }
          : { manager_membership_id: null, title: null },
      )
      const links = await device.rows('department_members')
      expect(links.some((one) => one.department_id === shared && one.membership_id === membershipId)).toBe(
        !can.structure,
      )
    }
  })

  it(`${can.settings ? 'changes' : 'does not change'} the company settings`, async () => {
    const refused = await offline(['update orgs set name = ?, currency = ? where id = ?', ['Renamed', 'PKR', orgId]])
    expect(refused).toEqual(can.settings ? [] : ['forbidden'])
    for (const device of [own, admins]) {
      expect(await row(device, 'orgs', orgId)).toMatchObject(
        can.settings ? { name: 'Renamed', currency: 'PKR' } : { name: 'Test company', currency: 'USD' },
      )
    }
  })

  // Last, so that everything above is in it.
  it(`${can.audit ? 'reads' : 'does not read'} the audit log`, async () => {
    await synced()
    const stored = (await sql`select id from audit_events where org_id = ${orgId}`).map((one) => one.id as string)
    expect((await admins.rows('audit_events')).map((one) => one.id)).toEqual(stored.sort())
    expect((await own.rows('audit_events')).map((one) => one.id)).toEqual(can.audit ? stored.sort() : [])
    // What they did is in it, under their name.
    const kinds = await sql`select distinct entity from audit_events
      where org_id = ${orgId} and actor_id = ${actor.id} order by entity`
    expect(kinds.map((one) => one.entity)).toEqual(
      [
        ...(can.structure ? ['department_members', 'departments'] : []),
        ...(can.invites.length ? ['invitations'] : []),
        'memberships', // at least the copy of their own name
        ...(can.settings ? ['orgs'] : []),
      ],
    )
  })
})
