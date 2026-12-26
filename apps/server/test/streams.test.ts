import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { Role } from '@graphbrain/domain'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { ageAudit } from '../src/jobs/ageAudit'
import { addMember, type Person } from './helpers/app'
import { as } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { syncAs, type Device } from './helpers/syncClient'

const roles = ['admin', 'hr', 'finance', 'member', 'guest'] as const

/** Every synced table, with the columns that must stay on the server. */
const synced: Record<string, string[]> = {
  orgs: [],
  // email_notifications and can_manage_projects join the streams with the project tables.
  profiles: ['email_notifications'],
  memberships: ['deactivated_at', 'can_manage_projects'],
  departments: [],
  department_members: [],
  invitations: ['token_hash', 'invited_by_membership_id'],
  audit_events: ['synced', 'created_at', 'updated_at'],
  write_rejections: [],
}
const tables = Object.keys(synced)
/** Read by the service to build `memberships` rows for guests, and never sent itself. */
const serverSide = ['department_people']
/** Published for stage 2a, but in no stream yet. */
const notStreamed = [
  ...['projects', 'project_members', 'project_statuses', 'project_labels', 'tasks'],
  ...['task_labels', 'task_updates', 'comments', 'attachments', 'task_events'],
  ...['notifications', 'project_people'],
]
const SECRET = `secret-${randomUUID()}`

let orgId: string
let otherOrg: string
let outsider: Person // admin of the other company, and in nothing else
const people = {} as Record<Role | 'formerAdmin' | 'formerGuest', Person>
let shared: string // department of the member, the guest and both former people
let hidden: string // department of finance only
const links = {} as Record<string, string>
let invitation: string
const rejections = {} as Record<'member' | 'formerAdmin', string>

const devices: Device[] = []
afterAll(async () => {
  await Promise.all(devices.map((device) => device.close()))
  await sql.end()
})

/** A device that has everything the user may have right now. */
async function deviceOf(user: { id: string; token: string }) {
  const device = await syncAs(user)
  devices.push(device)
  await device.waitForSync()
  return device
}

const ids = async (device: Device, table: string) => (await device.rows(table)).map((r) => r.id)
const sorted = (...values: string[]) => values.sort()

async function addDepartment(org: string, name: string) {
  const id = randomUUID()
  await sql`insert into departments (id, org_id, name) values (${id}, ${org}, ${name})`
  return id
}

async function addLink(org: string, departmentId: string, membershipId: string) {
  const id = randomUUID()
  await sql`insert into department_members (id, org_id, department_id, membership_id)
    values (${id}, ${org}, ${departmentId}, ${membershipId})`
  return id
}

async function addMembership(org: string, userId: string, role: Role) {
  const id = randomUUID()
  await sql`insert into memberships (id, org_id, user_id, role) values (${id}, ${org}, ${userId}, ${role})`
  return id
}

async function addInvitation(org: string, tokenHash: string = randomUUID()) {
  const [row] = await sql`insert into invitations (org_id, email, role, token_hash, expires_at)
    values (${org}, 'new@example.com', 'member', ${tokenHash}, now()) returning id`
  return row!.id as string
}

async function addRejection(org: string, userId: string) {
  const [row] = await sql`insert into write_rejections (user_id, org_id, client_tx_id, reason_code, message, payload)
    values (${userId}, ${org}, ${randomUUID()}, 'forbidden', 'No', '{"ops": []}') returning id`
  return row!.id as string
}

const deactivate = (...memberships: string[]) =>
  sql`update memberships set status = 'deactivated' where id in ${sql(memberships)}`

async function newOrg() {
  const admin = await createUser(uniqueEmail('admin'))
  const { orgId, membershipId } = await createOrg(admin.id)
  return { orgId, admin: { ...admin, membershipId } }
}

/** What row-level security lets the user read, less the audit events that no longer sync. */
async function readable(userId: string, table: string) {
  const rows = await as(userId, (tx) => tx`select id from ${tx(table)}`)
  const ids = rows.map((r) => r.id as string).sort()
  if (table !== 'audit_events') return ids
  // People cannot read this column.
  const unsynced = await sql`select id from audit_events where id in ${sql(ids)} and not synced`
  return ids.filter((id) => !unsynced.some((row) => row.id === id))
}

beforeAll(async () => {
  ;({ orgId, admin: people.admin } = await newOrg())
  for (const role of ['hr', 'finance', 'member', 'guest'] as const) {
    people[role] = await addMember(orgId, role)
  }
  people.formerAdmin = await addMember(orgId, 'admin')
  people.formerGuest = await addMember(orgId, 'guest')

  shared = await addDepartment(orgId, 'Shared')
  hidden = await addDepartment(orgId, 'Hidden')
  await sql`update departments set lead_membership_id = ${people.hr.membershipId}, parent_id = ${hidden}
    where id = ${shared}`
  for (const who of ['member', 'guest', 'formerAdmin', 'formerGuest'] as const) {
    links[who] = await addLink(orgId, shared, people[who].membershipId)
  }
  links.finance = await addLink(orgId, hidden, people.finance.membershipId)
  invitation = await addInvitation(orgId, SECRET)
  rejections.member = await addRejection(orgId, people.member.id)
  rejections.formerAdmin = await addRejection(orgId, people.formerAdmin.id)
  await sql`insert into applied_transactions (client_tx_id, user_id)
    values (${randomUUID()}, ${people.admin.id})`
  await deactivate(people.formerAdmin.membershipId, people.formerGuest.membershipId)

  // The other company has a row in every table too.
  ;({ orgId: otherOrg, admin: outsider } = await newOrg())
  const department = await addDepartment(otherOrg, 'Theirs')
  await addLink(otherOrg, department, outsider.membershipId)
  await addInvitation(otherOrg)
  await addRejection(otherOrg, outsider.id)
})

describe('what each role receives', () => {
  const directory = () => ({
    orgs: [orgId],
    memberships: sorted(...Object.values(people).map((p) => p.membershipId)),
    departments: sorted(shared, hidden),
    department_members: sorted(...Object.values(links)),
    invitations: [],
    audit_events: [],
    write_rejections: [],
  })
  const auditOf = async (org: string) =>
    (await sql`select id from audit_events where org_id = ${org}`).map((r) => r.id as string).sort()

  const expected: Record<Role, () => Promise<Record<string, string[]>>> = {
    admin: async () => ({
      ...directory(),
      invitations: [invitation],
      audit_events: await auditOf(orgId),
    }),
    hr: async () => ({ ...directory(), invitations: [invitation] }),
    finance: async () => directory(),
    member: async () => ({ ...directory(), write_rejections: [rejections.member] }),
    guest: async () => {
      const { member, guest, formerAdmin, formerGuest } = people
      return {
        ...directory(),
        memberships: sorted(
          ...[member, guest, formerAdmin, formerGuest].map((p) => p.membershipId),
        ),
        departments: [shared],
        department_members: sorted(
          ...[links.member!, links.guest!, links.formerAdmin!, links.formerGuest!],
        ),
      }
    },
  }

  it.each(roles)('%s', async (role) => {
    const device = await deviceOf(people[role])
    const want = { ...(await expected[role]()), profiles: [people[role].id] }
    const got: Record<string, string[]> = {}
    for (const table of tables) got[table] = await ids(device, table)
    expect(got).toEqual(want)
    // Also nothing in any other table.
    expect(new Set((await device.received()).map((r) => r.table))).toEqual(
      new Set(Object.entries(want).filter(([, rows]) => rows.length > 0).map(([table]) => table)),
    )
  })

  it.each(['formerAdmin', 'formerGuest'] as const)('%s: only what is their own', async (who) => {
    const device = await deviceOf(people[who])
    const own = who === 'formerAdmin' ? [rejections.formerAdmin] : []
    expect((await device.received()).map((r) => r.id).sort()).toEqual(
      sorted(people[who].id, ...own),
    )
  })

  it('is exactly what row-level security lets them read', async () => {
    for (const [who, user] of Object.entries({ ...people, outsider })) {
      const device = await deviceOf(user)
      for (const table of tables) {
        expect(await ids(device, table), `${who}: ${table}`).toEqual(await readable(user.id, table))
      }
    }
  })
})

describe('columns', () => {
  it('are all but the ones listed above, with the values of the database', async () => {
    // An admin with a department and a rejection receives rows of every table.
    const { orgId: org, admin } = await newOrg()
    await addLink(org, await addDepartment(org, 'Any'), admin.membershipId)
    await addInvitation(org)
    await addRejection(org, admin.id)
    const device = await deviceOf(admin)

    for (const table of tables) {
      const columns = await sql`select column_name as name from information_schema.columns
        where table_schema = 'public' and table_name = ${table}`
      const want = columns.map((c) => c.name as string).filter((c) => !synced[table]!.includes(c))
      const [row] = await device.rows(table)
      expect(Object.keys(row!).sort(), table).toEqual(want.sort())

      const [stored] = await sql`select ${sql(want)} from ${sql(table)} where id = ${row!.id}`
      for (const column of want) {
        const value = stored![column]
        if (value instanceof Date) {
          expect(new Date(row![column] as string), `${table}.${column}`).toEqual(value)
        } else if (value !== null && typeof value === 'object') {
          expect(JSON.parse(row![column] as string), `${table}.${column}`).toEqual(value)
        } else {
          expect(row![column], `${table}.${column}`).toEqual(value)
        }
      }
    }
  })

  it('never include a token hash or the moment of a deactivation', async () => {
    const received = await (await deviceOf(people.admin)).received()
    // The audit log has the invitation and both deactivations, so this is no empty check.
    expect(received.filter((r) => r.data.includes(invitation)).length).toBeGreaterThan(1)
    expect(received.filter((r) => r.data.includes('deactivated')).length).toBeGreaterThan(2)
    for (const { data } of received) {
      expect(data).not.toContain('token_hash')
      expect(data).not.toContain(SECRET)
      expect(data).not.toContain('deactivated_at')
    }
  })

  it('of an invitation are the same for HR as for an admin', async () => {
    const [hr, admin] = [await deviceOf(people.hr), await deviceOf(people.admin)]
    const rows = await hr.rows('invitations')
    expect(rows).toHaveLength(1)
    expect(rows).toEqual(await admin.rows('invitations'))
    for (const { data } of await hr.received()) {
      expect(data).not.toContain('token_hash')
      expect(data).not.toContain(SECRET)
    }
  })

  it('come from exactly the tables the service may read', async () => {
    const published = await sql`select tablename from pg_publication_tables
      where pubname = 'powersync' and schemaname = 'public'`
    expect(published.map((r) => r.tablename).sort()).toEqual(
      [...tables, ...serverSide, ...notStreamed].sort(),
    )
    const privileges = await sql`select c.relname as table, p as privilege
      from pg_class c, unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
      where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
        and has_table_privilege('powersync_role', c.oid, p)`
    expect(privileges.map((r) => `${r.privilege} ${r.table}`).sort()).toEqual(
      [...tables, ...serverSide, ...notStreamed].map((table) => `SELECT ${table}`).sort(),
    )
  })
})

describe('the streams', () => {
  type Stream = { auto_subscribe?: boolean; with?: Record<string, string>; queries: string[] }

  it('are what the service of both local stacks serves', async () => {
    for (const folder of ['powersync', 'test-stack/powersync']) {
      const file = new URL(`../../../infra/${folder}/service.yaml`, import.meta.url)
      const config = parse(await readFile(file, 'utf8'), {
        customTags: [{ tag: '!env', resolve: (name: string) => name }],
      }) as { sync_config: unknown }
      expect(config.sync_config, folder).toEqual({ path: 'sync-streams.yaml' })
    }
  })

  // The tests here only see what a device receives by itself. A stream it has to
  // ask for, or that trusts what it sends, would go unnoticed without this.
  it('are these five, all automatic, and depend on the signed-in user alone', async () => {
    const file = new URL('../../../infra/powersync/sync-streams.yaml', import.meta.url)
    const config = parse(await readFile(file, 'utf8')) as { streams: Record<string, Stream> }
    expect(Object.keys(config).sort()).toEqual(['config', 'streams'])
    expect(Object.keys(config.streams).sort()).toEqual(
      ['admin', 'company', 'guest', 'invitations', 'own'],
    )
    for (const [name, stream] of Object.entries(config.streams)) {
      expect(stream.auto_subscribe, name).toBe(true)
      const known = ['auto_subscribe', 'queries', 'with']
      expect(Object.keys(stream).filter((key) => !known.includes(key)), name).toEqual([])
      for (const query of [...stream.queries, ...Object.values(stream.with ?? {})]) {
        expect(query).not.toMatch(/subscription|connection|request|parameter/i)
        // Includes every other function of `auth`.
        expect(query.match(/\w+\s*\(/g) ?? []).toEqual(
          (query.match(/auth\.user_id\(\)/g) ?? []).map(() => 'user_id('),
        )
      }
      // Every query, or the CTE it uses, starts from the user.
      for (const query of stream.queries) {
        const used = Object.keys(stream.with ?? {}).find((cte) => query.includes(` IN ${cte}`))
        expect(used ? stream.with![used] : query, name).toContain('user_id()')
      }
    }
  })

  it('ignore whatever a device claims', async () => {
    const claims = {
      ...{ user_id: people.admin.id, sub: people.admin.id, role: 'admin', status: 'active' },
      ...{ org_id: orgId, id: orgId, department_id: hidden, member_orgs: orgId, admin_orgs: orgId },
    }
    for (const user of [outsider, people.guest, people.formerAdmin]) {
      const device = await syncAs(user, claims)
      devices.push(device)
      // Offline, because each new subscription would restart the connection.
      await device.goOffline()
      const names = ['own', 'company', 'guest', 'invitations', 'admin']
      for (const name of [...names, 'memberships', 'department_people']) {
        await device.subscribe(name, claims)
      }
      await device.goOnline()
      await device.waitForSync()
      for (const table of tables) {
        expect(await ids(device, table), table).toEqual(await readable(user.id, table))
      }
      const received = await device.received()
      expect(received.filter((r) => !tables.includes(r.table))).toEqual([])
    }
  })
})

describe('two companies', () => {
  it('nothing crosses, whatever the roles are', async () => {
    // Admin of a new company and guest in the first: neither role reaches into the other.
    const { orgId: own, admin: both } = await newOrg()
    await addInvitation(own)
    const theirMembership = await addMembership(orgId, both.id, 'guest')
    const theirLink = await addLink(orgId, shared, theirMembership)
    const device = await deviceOf(both)

    const ofCompany = async (table: string, org: string) =>
      (await device.rows(table)).filter((r) => (r.org_id ?? r.id) === org).map((r) => r.id)

    expect(await ids(device, 'orgs')).toEqual(sorted(own, orgId))
    expect(await ofCompany('invitations', own)).toHaveLength(1)
    expect((await ofCompany('audit_events', own)).length).toBeGreaterThan(0)
    expect(await ofCompany('invitations', orgId)).toEqual([])
    expect(await ofCompany('audit_events', orgId)).toEqual([])
    expect(await ofCompany('departments', orgId)).toEqual([shared])
    expect(await ofCompany('memberships', orgId)).not.toContain(people.finance.membershipId)

    // Nobody receives a row of a company they are not in.
    for (const user of [both, outsider, people.guest, people.admin]) {
      const other = await deviceOf(user)
      const allowed = (await sql`select org_id from memberships
        where user_id = ${user.id} and status = 'active'`).map((r) => r.org_id)
      for (const table of tables.filter((t) => t !== 'profiles')) {
        for (const row of await other.rows(table)) {
          expect(allowed, `${table} ${row.id}`).toContain(row.org_id ?? row.id)
        }
      }
    }

    await sql`delete from department_members where id = ${theirLink}`
    await deactivate(theirMembership)
  })
})

describe('changes in access, at the next sync', () => {
  it.each(roles)('a deactivated %s loses that company only', async (role) => {
    const { orgId: org, admin } = await newOrg()
    const person = await addMember(org, role)
    const department = await addDepartment(org, 'Team')
    await addLink(org, department, person.membershipId)
    await addLink(org, department, admin.membershipId)
    await addInvitation(org)
    const rejection = await addRejection(org, person.id)
    const { orgId: stays } = await createOrg(person.id)

    const device = await deviceOf(person)
    expect(await ids(device, 'orgs')).toEqual(sorted(org, stays))
    expect((await device.rows('memberships')).filter((r) => r.org_id === org)).toHaveLength(2)
    const invites = role === 'admin' || role === 'hr'
    expect(await ids(device, 'invitations')).toHaveLength(invites ? 1 : 0)

    // The device is away while it happens.
    await device.goOffline()
    await deactivate(person.membershipId)
    await device.goOnline()
    await device.waitForSync()

    expect(await ids(device, 'orgs')).toEqual([stays])
    const left = (await device.received()).filter((r) => r.data.includes(org))
    expect(left.map((r) => r.id)).toEqual([rejection])
    expect(await ids(device, 'write_rejections')).toEqual([rejection])
    expect(await ids(device, 'profiles')).toEqual([person.id])

    // The others keep the person, so that history has a name.
    const colleague = await deviceOf(admin)
    expect(await colleague.rows('memberships')).toContainEqual(
      expect.objectContaining({ id: person.membershipId, status: 'deactivated' }),
    )
  })

  it.each(['finance', 'member', 'guest'] as const)('HR who becomes %s loses the invitations', async (role) => {
    const { orgId: org } = await newOrg()
    const person = await addMember(org, 'hr')
    const pending = await addInvitation(org)
    const device = await deviceOf(person)
    expect(await ids(device, 'invitations')).toEqual([pending])

    await sql`update memberships set role = ${role} where id = ${person.membershipId}`
    await device.waitForSync()
    expect(await ids(device, 'invitations')).toEqual([])
    expect((await device.received()).filter((r) => r.data.includes(pending))).toEqual([])
    expect(await ids(device, 'orgs')).toEqual([org])
  })

  it('follow role and department changes while connected', async () => {
    const { orgId: org, admin } = await newOrg()
    const guest = await addMember(org, 'guest')
    const colleague = await addMember(org, 'member')
    const [a, b] = [await addDepartment(org, 'A'), await addDepartment(org, 'B')]
    const inA = await addLink(org, a, guest.membershipId)
    await addLink(org, a, colleague.membershipId)
    await addLink(org, b, admin.membershipId)
    const device = await deviceOf(guest)
    await addInvitation(org)
    const everyone = sorted(admin.membershipId, guest.membershipId, colleague.membershipId)

    const see = async (departments: string[], members: string[]) => {
      await device.waitForSync()
      expect(await ids(device, 'orgs')).toEqual([org])
      expect(await ids(device, 'departments')).toEqual(sorted(...departments))
      expect(await ids(device, 'memberships')).toEqual(sorted(...members))
    }
    await see([a], [guest.membershipId, colleague.membershipId])

    // Moving to another department swaps the people.
    await sql`update department_members set department_id = ${b} where id = ${inA}`
    await see([b], [guest.membershipId, admin.membershipId])
    await sql`delete from department_members where id = ${inA}`
    await see([], [guest.membershipId])

    // A guest who becomes a member gains the directory, and loses it again.
    await sql`update memberships set role = 'member' where id = ${guest.membershipId}`
    await see([a, b], everyone)
    expect(await ids(device, 'audit_events')).toEqual([])
    await sql`update memberships set role = 'admin' where id = ${guest.membershipId}`
    await see([a, b], everyone)
    expect((await device.rows('audit_events')).length).toBeGreaterThan(0)
    expect(await ids(device, 'invitations')).toHaveLength(1)

    // An admin who becomes a member keeps the directory only.
    await sql`update memberships set role = 'member' where id = ${guest.membershipId}`
    await see([a, b], everyone)
    expect(await ids(device, 'audit_events')).toEqual([])
    expect(await ids(device, 'invitations')).toEqual([])
    await sql`update memberships set role = 'guest' where id = ${guest.membershipId}`
    await see([], [guest.membershipId])
    expect(await ids(device, 'audit_events')).toEqual([])
  })
})

describe('a guest', () => {
  it('receives the same people as everybody else, also after a change', async () => {
    const { orgId: org, admin } = await newOrg()
    const [guest, colleague] = [await addMember(org, 'guest'), await addMember(org, 'member')]
    // Together in two departments, so every person reaches the guest twice.
    for (const department of [await addDepartment(org, 'A'), await addDepartment(org, 'B')]) {
      for (const person of [guest, colleague, admin]) {
        await addLink(org, department, person.membershipId)
      }
    }
    const [theirs, full] = [await deviceOf(guest), await deviceOf(admin)]
    const same = async () => {
      await Promise.all([theirs.waitForSync(), full.waitForSync()])
      const rows = await theirs.rows('memberships')
      expect(rows).toHaveLength(3)
      expect(rows).toEqual(await full.rows('memberships'))
      return rows.find((r) => r.id === colleague.membershipId)
    }
    await same()
    await sql`update memberships set title = 'Designer', manager_membership_id = ${admin.membershipId}
      where id = ${colleague.membershipId}`
    await sql`update profiles set full_name = 'Sara Khan' where id = ${colleague.id}`
    expect(await same()).toMatchObject({ title: 'Designer', full_name: 'Sara Khan' })
    await deactivate(colleague.membershipId)
    expect(await same()).toMatchObject({ status: 'deactivated' })
  })
})

describe('audit log', () => {
  it('leaves devices after 90 days and stays in the database', async () => {
    const { orgId: org, admin } = await newOrg()
    const now = new Date()
    const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const add = async (at: Date) => {
      const [row] = await sql`insert into audit_events (org_id, action, entity, entity_id, at)
        values (${org}, 'update', 'orgs', ${org}, ${at}) returning id`
      return row!.id as string
    }
    const [old, recent] = [await add(daysAgo(90.01)), await add(daysAgo(89.99))]
    const device = await deviceOf(admin)
    expect(await ids(device, 'audit_events')).toEqual(expect.arrayContaining([old, recent]))

    expect(await ageAudit(sql, now)).toBeGreaterThan(0)
    await device.waitForSync()
    const left = await ids(device, 'audit_events')
    expect(left).toContain(recent)
    expect(left).not.toContain(old)
    expect(await as(admin.id, (tx) => tx`select id from audit_events where id = ${old}`)).toHaveLength(1)
    // Nothing left to do for this company.
    await ageAudit(sql, now)
    expect(await sql`select id from audit_events where org_id = ${org} and not synced`).toHaveLength(1)
  })
})

describe('a change made offline', () => {
  it('reaches the database and the other devices', async () => {
    const { orgId: org, admin } = await newOrg()
    const [first, second] = [await deviceOf(admin), await deviceOf(admin)]
    const id = randomUUID()
    await first.goOffline()
    await first.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [
      id,
      org,
      'Offline',
    ])
    expect(await ids(first, 'departments')).toEqual([id])
    await second.waitForSync()
    expect(await ids(second, 'departments')).toEqual([])

    await first.goOnline()
    await first.waitForSync()
    await second.waitForSync()
    for (const device of [first, second]) {
      expect(await device.rows('departments')).toEqual([
        expect.objectContaining({ id, name: 'Offline', created_at: expect.any(String) }),
      ])
    }
  })
})
