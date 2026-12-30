import { randomUUID } from 'node:crypto'
import type { Role } from '@graphbrain/domain'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { addMember } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { addProject } from './helpers/projects'
import { checkpointCounts, syncAs } from './helpers/syncClient'

// The size stage 1 is built for: docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md,
// sections 3 and 12.
const PEOPLE = 300
const DEPARTMENTS = 50
const AUDIT_EVENTS = 2000
/** PowerSync refuses a user above 1,000 buckets, or 1,000 parameter query results. */
const LIMIT = 1000
/** First sync of this size; the Task 2 spike measured under 30 s on a quiet stack, the room is for the load of a test run. */
const FIRST_SYNC_MS = 60_000

type User = Awaited<ReturnType<typeof createUser>>

let admin: User // of three such companies
let guest: User // in 10 departments of the first
let busyGuest: User // in 10 departments that each have everybody, of a fourth
const orgs: string[] = []

/**
 * A company of PEOPLE, `user` included. The first `full` departments have
 * everybody and the others about 12 people, each person being in two of them.
 */
async function addCompany(user: User, role: Role, colleagues: string[], full = 1) {
  const org = randomUUID()
  await sql.begin(async (tx) => {
    await tx`insert into orgs (id, name, slug, timezone, currency)
      values (${org}, 'Large', ${`large-${org}`}, 'UTC', 'USD')`
    const people = [user.id, ...colleagues].map((userId, index) => ({
      id: randomUUID(),
      org_id: org,
      user_id: userId,
      role: index === 0 ? role : index === 1 ? 'admin' : 'member',
    }))
    await tx`insert into memberships ${tx(people)}`
    const departments = Array.from({ length: DEPARTMENTS }, (_, index) => ({
      id: randomUUID(),
      org_id: org,
      name: `Department ${index}`,
    }))
    await tx`insert into departments ${tx(departments)}`
    const everybody = Array.from({ length: full }, (_, index) => index)
    const small = DEPARTMENTS - full
    const links = people.flatMap((person, index) =>
      [...everybody, full + (index % small), full + ((index + 7) % small)].map((department) => ({
        id: randomUUID(),
        org_id: org,
        department_id: departments[department]!.id,
        membership_id: person.id,
      })),
    )
    await tx`insert into department_members ${tx(links)}`
    await tx`insert into audit_events (org_id, action, entity, entity_id, before, after)
      select ${org}, 'update', 'memberships', m.id, to_jsonb(m) - 'deactivated_at', to_jsonb(m) - 'deactivated_at'
      from generate_series(1, ${Math.ceil(AUDIT_EVENTS / PEOPLE)}), memberships m
      where m.org_id = ${org}`
  })
  orgs.push(org)
  return org
}

/** Adds the guest to the first 10 departments. */
async function addGuest(user: User, org: string) {
  const membershipId = randomUUID()
  await sql`insert into memberships (id, org_id, user_id, role)
    values (${membershipId}, ${org}, ${user.id}, 'guest')`
  await sql`insert into department_members (id, org_id, department_id, membership_id)
    select gen_random_uuid(), org_id, id, ${membershipId} from departments
    where org_id = ${org} order by split_part(name, ' ', 2)::int limit 10`
}

/** Without passwords: only the admin and the guest sign in. */
async function addPeople(count: number) {
  const people = Array.from({ length: count }, () => ({
    id: randomUUID(),
    email: uniqueEmail('colleague'),
  }))
  await sql`insert into auth.users ${sql(people)}`
  return people.map((person) => person.id)
}

beforeAll(async () => {
  admin = await createUser(uniqueEmail('admin'))
  guest = await createUser(uniqueEmail('guest'))
  const colleagues = await addPeople(PEOPLE - 1)
  for (let i = 0; i < 3; i++) await addCompany(admin, 'admin', colleagues)

  // The guests come on top.
  await addGuest(guest, orgs[0]!)
  busyGuest = await createUser(uniqueEmail('busy-guest'))
  await addGuest(busyGuest, await addCompany(await createUser(uniqueEmail('admin')), 'admin', colleagues, 10))

  // Wait until the service has all of it, so that only the device is timed below.
  const other = await createUser(uniqueEmail('other'))
  const device = await syncAs(other)
  await device.waitForSync()
  await device.close()
}, 150_000)

afterAll(() => sql.end())

async function measure(user: User) {
  const start = new Date()
  const device = await syncAs(user)
  try {
    await device.waitForSync()
    const firstSyncMs = Date.now() - start.getTime()
    const counts: Record<string, number> = {}
    for (const table of ['orgs', 'memberships', 'departments', 'department_members', 'audit_events']) {
      counts[table] = (await device.rows(table)).length
    }
    const checkpoints = await checkpointCounts(user.id, start)
    expect(checkpoints.length).toBeGreaterThan(0)
    const buckets = Math.max(...checkpoints.map((c) => c.buckets))
    const parameterResults = Math.max(...checkpoints.map((c) => c.parameterResults))
    return { buckets, parameterResults, firstSyncMs, counts }
  } finally {
    await device.close()
  }
}

it('an admin of 3 companies of 300 people', async () => {
  const { counts, ...result } = await measure(admin)
  console.log('admin', result, counts)
  expect(counts).toMatchObject({
    orgs: 3,
    memberships: 3 * PEOPLE + 1, // and the guest
    departments: 3 * DEPARTMENTS,
    department_members: 3 * 3 * PEOPLE + 10,
  })
  expect(counts.audit_events).toBeGreaterThan(3 * AUDIT_EVENTS)
  expect(result.buckets).toBeLessThan(LIMIT)
  expect(result.parameterResults).toBeLessThan(LIMIT)
  expect(result.firstSyncMs).toBeLessThan(FIRST_SYNC_MS)
}, 90_000)

it('a guest in 10 departments, one of them with everybody', async () => {
  const { counts, ...result } = await measure(guest)
  console.log('guest', result, counts)
  expect(counts).toMatchObject({
    orgs: 1,
    memberships: PEOPLE + 1,
    departments: 10,
    audit_events: 0,
  })
  expect(result.buckets).toBeLessThan(LIMIT)
  expect(result.parameterResults).toBeLessThan(LIMIT)
  expect(result.firstSyncMs).toBeLessThan(FIRST_SYNC_MS)
}, 90_000)

it('a guest in 10 departments that each have everybody', async () => {
  const { counts, ...result } = await measure(busyGuest)
  console.log('busy guest', result, counts)
  expect(counts).toMatchObject({
    orgs: 1,
    memberships: PEOPLE + 1,
    departments: 10,
    department_members: 10 * (PEOPLE + 1),
  })
  // The number of people must not matter: their own rows, the company, 10 departments.
  expect(result.buckets).toBe(12)
  expect(result.parameterResults).toBeLessThan(50)
  expect(result.firstSyncMs).toBeLessThan(FIRST_SYNC_MS)
}, 90_000)

it.each(['member', 'guest'] as const)('a %s in 50 projects', async (role) => {
  const PROJECTS = 50
  const founder = await createUser(uniqueEmail('admin'))
  const company = await createOrg(founder.id)
  const person = await addMember(company.orgId, role)
  for (let i = 0; i < PROJECTS; i++) {
    await addProject(company.orgId, { ...founder, membershipId: company.membershipId }, [[person]])
  }
  const start = new Date()
  const device = await syncAs(person)
  try {
    await device.waitForSync()
    expect(await device.rows('tasks')).toHaveLength(2 * PROJECTS)
    expect(await device.rows('notifications')).toHaveLength(PROJECTS)
    const last = (await checkpointCounts(person.id, start)).at(-1)!
    console.log(role, 'in 50 projects', last)
    // Three times as many must fit as well.
    expect(3 * last.buckets).toBeLessThan(LIMIT)
    expect(3 * last.parameterResults).toBeLessThan(LIMIT)
  } finally {
    await device.close()
  }
}, 90_000)
