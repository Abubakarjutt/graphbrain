import { randomUUID } from 'node:crypto'
import type { TransactionSql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { as, attempt, DENIED, type Run } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { PROJECT_TABLES } from './helpers/projects'

const roles = ['admin', 'hr', 'finance', 'member', 'guest'] as const
type Role = (typeof roles)[number]

// One company for the whole file. Every write below is rolled back.
let orgId: string
let otherOrg: string
let outsider: string // admin of the other company only
let formerAdmin: string
let formerGuest: string
const users = {} as Record<Role, string>
const memberships = {} as Record<Role | 'formerAdmin' | 'formerGuest', string>
let shared: string // department of the member, the guest and both former people
let hidden: string // department of finance only
const links = {} as Record<'member' | 'guest' | 'formerAdmin' | 'formerGuest' | 'finance', string>
let invitation: string
let rejection: string // the member's
let formerRejection: string // the former admin's

const newUser = async (name: string) => (await createUser(uniqueEmail(name))).id

async function addMembership(org: string, userId: string, role: Role) {
  const id = randomUUID()
  await sql`insert into memberships (id, org_id, user_id, role) values (${id}, ${org}, ${userId}, ${role})`
  return id
}

async function addDepartment(name: string) {
  const id = randomUUID()
  await sql`insert into departments (id, org_id, name) values (${id}, ${orgId}, ${name})`
  return id
}

async function addLink(departmentId: string, membershipId: string) {
  const id = randomUUID()
  await sql`insert into department_members (id, org_id, department_id, membership_id)
    values (${id}, ${orgId}, ${departmentId}, ${membershipId})`
  return id
}

async function addRejection(userId: string) {
  const [row] = await sql`insert into write_rejections (user_id, org_id, client_tx_id, reason_code, message, payload)
    values (${userId}, ${orgId}, ${randomUUID()}, 'forbidden', 'No', '{}') returning id`
  return row!.id as string
}

beforeAll(async () => {
  users.admin = await newUser('admin')
  ;({ orgId, membershipId: memberships.admin } = await createOrg(users.admin))
  for (const role of ['hr', 'finance', 'member', 'guest'] as const) {
    users[role] = await newUser(role)
    memberships[role] = await addMembership(orgId, users[role], role)
  }
  formerAdmin = await newUser('former-admin')
  memberships.formerAdmin = await addMembership(orgId, formerAdmin, 'admin')
  formerGuest = await newUser('former-guest')
  memberships.formerGuest = await addMembership(orgId, formerGuest, 'guest')

  shared = await addDepartment('Shared')
  hidden = await addDepartment('Hidden')
  for (const who of ['member', 'guest', 'formerAdmin', 'formerGuest'] as const) {
    links[who] = await addLink(shared, memberships[who])
  }
  links.finance = await addLink(hidden, memberships.finance)
  await sql`update memberships set status = 'deactivated'
    where id in (${memberships.formerAdmin}, ${memberships.formerGuest})`

  // Being an admin elsewhere must not add anything here.
  outsider = await newUser('outsider')
  otherOrg = (await createOrg(outsider)).orgId
  for (const id of [users.guest, users.member, formerAdmin]) {
    await addMembership(otherOrg, id, 'admin')
  }

  const [row] = await sql`insert into invitations (org_id, email, role, token_hash, expires_at)
    values (${orgId}, 'new@example.com', 'member', ${randomUUID()}, now()) returning id`
  invitation = row!.id
  rejection = await addRejection(users.member)
  formerRejection = await addRejection(formerAdmin)
  await sql`insert into applied_transactions (client_tx_id, user_id) values (${randomUUID()}, ${users.admin})`
})

afterAll(() => sql.end())

/** Ids of this company's rows that the user can read. */
async function visible(userId: string, table: string) {
  const column = table === 'orgs' ? 'id' : 'org_id'
  const rows = await as(
    userId,
    (tx) => tx`select id from ${tx(table)} where ${tx(column)} = ${orgId}`,
  )
  return rows.map((r) => r.id as string).sort()
}

const sorted = (...ids: string[]) => ids.sort()

describe('reading', () => {
  it.each(['admin', 'hr', 'finance', 'member'] as const)(
    '%s sees the whole directory',
    async (role) => {
      expect(await visible(users[role], 'orgs')).toEqual([orgId])
      expect(await visible(users[role], 'memberships')).toEqual(
        sorted(...Object.values(memberships)),
      )
      expect(await visible(users[role], 'departments')).toEqual(sorted(shared, hidden))
      expect(await visible(users[role], 'department_members')).toEqual(
        sorted(...Object.values(links)),
      )
    },
  )

  it('guest sees only their departments and the people in them', async () => {
    const { member, guest, formerAdmin, formerGuest } = memberships
    expect(await visible(users.guest, 'orgs')).toEqual([orgId])
    expect(await visible(users.guest, 'departments')).toEqual([shared])
    expect(await visible(users.guest, 'memberships')).toEqual(
      sorted(member, guest, formerAdmin, formerGuest),
    )
    expect(await visible(users.guest, 'department_members')).toEqual(
      sorted(links.member, links.guest, links.formerAdmin, links.formerGuest),
    )
  })

  it('guest without a department sees the company and their own membership', async () => {
    const lonely = await newUser('lonely')
    const { orgId: org } = await createOrg(await newUser('admin'))
    const own = await addMembership(org, lonely, 'guest')
    expect([...(await as(lonely, (tx) => tx`select id from orgs`))]).toEqual([{ id: org }])
    expect([...(await as(lonely, (tx) => tx`select id from memberships`))]).toEqual([{ id: own }])
  })

  it('shows invitations to admins and HR, and the audit log to admins only', async () => {
    const [{ count }] = (await sql`select count(*)::int from audit_events
      where org_id = ${orgId}`) as unknown as [{ count: number }]
    expect(count).toBeGreaterThan(0)
    expect(await visible(users.admin, 'audit_events')).toHaveLength(count)
    for (const role of ['hr', 'finance', 'member', 'guest'] as const) {
      expect(await visible(users[role], 'audit_events'), role).toEqual([])
    }
    for (const role of ['admin', 'hr'] as const) {
      expect(await visible(users[role], 'invitations'), role).toEqual([invitation])
    }
    for (const role of ['finance', 'member', 'guest'] as const) {
      expect(await visible(users[role], 'invitations'), role).toEqual([])
    }
  })

  it.each([
    ['demoted', { role: 'member' }],
    ['deactivated', { status: 'deactivated' }],
  ])('hides invitations from %s HR', async (_, change) => {
    const user = await newUser('former-hr')
    const { orgId: org } = await createOrg(await newUser('admin'))
    const membership = await addMembership(org, user, 'hr')
    await sql`insert into invitations (org_id, email, role, token_hash, expires_at)
      values (${org}, 'new@example.com', 'member', ${randomUUID()}, now())`
    const invitations = () => as(user, (tx) => tx`select id from invitations`)
    expect(await invitations()).toHaveLength(1)
    await sql`update memberships set ${sql(change)} where id = ${membership}`
    expect(await invitations()).toHaveLength(0)
  })

  it('shows a profile and a rejected change to their owner only', async () => {
    for (const id of [...Object.values(users), formerAdmin, outsider]) {
      expect([...(await as(id, (tx) => tx`select id from profiles`))]).toEqual([{ id }])
    }
    for (const id of [users.admin, users.hr, users.guest, outsider]) {
      expect(await visible(id, 'write_rejections')).toEqual([])
    }
    expect(await visible(users.member, 'write_rejections')).toEqual([rejection])
  })

  const companyTables = [
    ...['orgs', 'memberships', 'departments', 'department_members'],
    ...['invitations', 'audit_events'],
  ]

  it.each(companyTables)('%s are empty for outsiders and deactivated people', async (table) => {
    expect((await visible(users.admin, table)).length).toBeGreaterThan(0)
    for (const id of [outsider, formerAdmin, formerGuest]) {
      expect(await visible(id, table)).toEqual([])
    }
  })

  it('keeps a rejected change visible to its author after deactivation', async () => {
    expect(await visible(formerAdmin, 'write_rejections')).toEqual([formerRejection])
  })

  it('gives nothing to a session without a user', async () => {
    for (const table of [...companyTables, 'profiles', 'write_rejections']) {
      const rows = await sql.begin(async (tx) => {
        await tx`set local role authenticated`
        return tx`select id from ${tx(table)}`
      })
      expect(rows, table).toHaveLength(0)
    }
  })
})

// Each statement aims at one existing row, or adds one, in the company.
const writes: Record<string, { by: Role[]; run: Run }> = {
  'edit company settings': {
    by: ['admin'],
    run: (tx) =>
      tx`update orgs set name = 'New', timezone = 'Asia/Karachi', currency = 'PKR' where id = ${orgId}`,
  },
  'set a title and line manager': {
    by: ['admin', 'hr'],
    run: (tx) => tx`update memberships set title = 'Designer', manager_membership_id = ${memberships.hr}
      where id = ${memberships.member}`,
  },
  'add a department': {
    by: ['admin', 'hr'],
    run: (tx) => tx`insert into departments (id, org_id, name, parent_id, lead_membership_id)
      values (${randomUUID()}, ${orgId}, 'New', ${shared}, ${memberships.member})`,
  },
  'change and archive a department': {
    by: ['admin', 'hr'],
    run: (tx) => tx`update departments set name = 'New', parent_id = ${hidden},
      lead_membership_id = ${memberships.member}, archived_at = now() where id = ${shared}`,
  },
  'add a department member': {
    by: ['admin', 'hr'],
    run: (tx) => tx`insert into department_members (id, org_id, department_id, membership_id)
      values (${randomUUID()}, ${orgId}, ${shared}, ${memberships.hr})`,
  },
  'move a department member': {
    by: ['admin', 'hr'],
    run: (tx) =>
      tx`update department_members set department_id = ${hidden}, membership_id = ${memberships.hr}
        where id = ${links.member}`,
  },
  'remove a department member': {
    by: ['admin', 'hr'],
    run: (tx) => tx`delete from department_members where id = ${links.member}`,
  },
}

describe('writing', () => {
  describe.each(Object.entries(writes))('%s', (_, { by, run }) => {
    it.each(roles)('as %s', async (role) => {
      const result = await attempt(users[role], run)
      if (by.includes(role)) expect(result).toBe(1)
      else expect([0, DENIED]).toContain(result)
    })

    it('as an outsider or a deactivated person', async () => {
      for (const id of [outsider, formerAdmin, formerGuest]) {
        expect([0, DENIED]).toContain(await attempt(id, run))
      }
    })
  })

  it('a profile: only your own', async () => {
    const edit: Run = (tx) => tx`update profiles set full_name = 'New', avatar_path = 'a.png',
      timezone = 'Asia/Karachi' where id = ${users.member}`
    expect(await attempt(users.member, edit)).toBe(1)
    for (const id of [users.admin, users.hr, outsider]) expect(await attempt(id, edit)).toBe(0)
  })

  it('a profile change still reaches the memberships', async () => {
    await as(users.finance, (tx) => tx`update profiles set full_name = 'Sara Khan'`)
    const [row] = await sql`select full_name from memberships where id = ${memberships.finance}`
    expect(row).toEqual({ full_name: 'Sara Khan' })
  })

  it('a rejected change: only its author can dismiss it', async () => {
    const dismiss: Run = (tx) =>
      tx`update write_rejections set dismissed_at = now() where id = ${rejection}`
    expect(await attempt(users.member, dismiss)).toBe(1)
    for (const id of [users.admin, users.guest, outsider]) {
      expect(await attempt(id, dismiss)).toBe(0)
    }
  })

  it('a row cannot be added to another company', async () => {
    const add: Run = (tx) =>
      tx`insert into departments (id, org_id, name) values (${randomUUID()}, ${otherOrg}, 'New')`
    expect(await attempt(outsider, add)).toBe(1)
    expect(await attempt(users.admin, add)).toBe(DENIED)
  })

  // The answer must be the same as for an id that exists nowhere.
  describe("cannot point at another company's rows", () => {
    let department: string
    let membership: string

    beforeAll(async () => {
      department = randomUUID()
      await as(outsider, async (tx) => {
        await tx`insert into departments (id, org_id, name) values (${department}, ${otherOrg}, 'Own')`
        const [row] = await tx`select id from memberships where user_id = ${outsider}`
        membership = row!.id
      })
    })

    const link = (tx: TransactionSql, departmentId: string, membershipId: string) =>
      tx`insert into department_members (id, org_id, department_id, membership_id)
        values (${randomUUID()}, ${otherOrg}, ${departmentId}, ${membershipId})`

    // `theirs` returns the other company's id, or in the second run an unknown one.
    type Theirs = (id: string) => string
    const cases: Record<string, (tx: TransactionSql, theirs: Theirs) => PromiseLike<unknown>> = {
      'parent of a new department': (tx, theirs) =>
        tx`insert into departments (id, org_id, name, parent_id)
          values (${randomUUID()}, ${otherOrg}, 'New', ${theirs(shared)})`,
      'parent of a department': (tx, theirs) =>
        tx`update departments set parent_id = ${theirs(shared)} where id = ${department}`,
      'department lead': (tx, theirs) =>
        tx`update departments set lead_membership_id = ${theirs(memberships.member)}
          where id = ${department}`,
      'line manager': (tx, theirs) =>
        tx`update memberships set manager_membership_id = ${theirs(memberships.member)}
          where id = ${membership}`,
      'department of a new link': (tx, theirs) => link(tx, theirs(shared), membership),
      'person of a new link': (tx, theirs) => link(tx, department, theirs(memberships.member)),
      'both sides of a link that exists there': (tx, theirs) =>
        link(tx, theirs(shared), theirs(memberships.member)),
      'department of an existing link': async (tx, theirs) => {
        await link(tx, department, membership)
        await tx`update department_members set department_id = ${theirs(shared)}
          where department_id = ${department}`
      },
    }

    it.each(Object.entries(cases))('%s', async (_, run) => {
      const outcome = (theirs: Theirs) =>
        as(outsider, (tx) => Promise.resolve(run(tx, theirs))).then(
          () => 'allowed',
          (e: { code?: string; constraint_name?: string }) => [e.code, e.constraint_name],
        )
      const real = await outcome((id) => id)
      expect(real).toEqual(['23503', expect.any(String)])
      expect(await outcome(() => randomUUID())).toEqual(real)
    })
  })

  it('is recorded in the audit log under that user', async () => {
    const id = randomUUID()
    await as(
      users.hr,
      (tx) => tx`insert into departments (id, org_id, name) values (${id}, ${orgId}, 'Audited')`,
    )
    const events = await sql`select actor_id from audit_events where entity_id = ${id}`
    expect([...events]).toEqual([{ actor_id: users.hr }])
    await sql`delete from departments where id = ${id}`
  })
})

describe('privileges', () => {
  const tables = [
    ...['orgs', 'profiles', 'memberships', 'departments', 'department_members'],
    ...['department_closure', 'invitations', 'audit_events', 'applied_transactions'],
    ...['write_rejections', 'department_people', 'project_people', 'files_to_delete'],
    ...PROJECT_TABLES,
  ]

  const serverOnly = [
    ...['department_closure', 'applied_transactions', 'department_people', 'project_people'],
    'files_to_delete',
  ]

  // The complete list. Anything a client may not write must not appear here.
  it('to write are exactly these', async () => {
    const rows = await sql`
      select c.relname || '.' || a.attname as col, lower(p) as privilege
      from pg_class c join pg_attribute a on a.attrelid = c.oid,
        unnest(array['INSERT', 'UPDATE']) p
      where c.relnamespace = 'public'::regnamespace and c.relname = any(${tables})
        and a.attnum > 0 and not a.attisdropped
        and has_column_privilege('authenticated', c.oid, a.attnum, p)`
    const of = (privilege: string) =>
      rows.filter((r) => r.privilege === privilege).map((r) => r.col as string).sort()
    expect(of('insert')).toEqual([
      'attachments.id',
      'attachments.mime_type',
      'attachments.name',
      'attachments.org_id',
      'attachments.path',
      'attachments.project_id',
      'attachments.size',
      'attachments.task_id',
      'attachments.uploader_membership_id',
      'comments.author_membership_id',
      'comments.body',
      'comments.id',
      'comments.mentions',
      'comments.org_id',
      'comments.project_id',
      'comments.task_id',
      'department_members.department_id',
      'department_members.id',
      'department_members.membership_id',
      'department_members.org_id',
      'departments.id',
      'departments.lead_membership_id',
      'departments.name',
      'departments.org_id',
      'departments.parent_id',
      'project_labels.colour',
      'project_labels.id',
      'project_labels.name',
      'project_labels.org_id',
      'project_labels.project_id',
      'project_members.id',
      'project_members.membership_id',
      'project_members.org_id',
      'project_members.project_id',
      'project_members.role',
      'project_statuses.category',
      'project_statuses.colour',
      'project_statuses.id',
      'project_statuses.name',
      'project_statuses.org_id',
      'project_statuses.position',
      'project_statuses.project_id',
      'projects.colour',
      'projects.created_by_membership_id',
      'projects.id',
      'projects.key',
      'projects.name',
      'projects.org_id',
      'task_labels.id',
      'task_labels.label_id',
      'task_labels.org_id',
      'task_labels.project_id',
      'task_labels.task_id',
      'task_updates.author_membership_id',
      'task_updates.data',
      'task_updates.id',
      'task_updates.org_id',
      'task_updates.project_id',
      'task_updates.task_id',
      'tasks.assignee_membership_id',
      'tasks.created_by_membership_id',
      'tasks.description_mentions',
      'tasks.due_date',
      'tasks.id',
      'tasks.org_id',
      'tasks.parent_id',
      'tasks.position',
      'tasks.priority',
      'tasks.project_id',
      'tasks.status_id',
      'tasks.title',
    ].sort())
    expect(of('update')).toEqual([
      'comments.body',
      'comments.deleted_at',
      'comments.edited_at',
      'comments.mentions',
      'department_members.department_id',
      'department_members.membership_id',
      'departments.archived_at',
      'departments.lead_membership_id',
      'departments.name',
      'departments.parent_id',
      'memberships.manager_membership_id',
      'memberships.title',
      'notifications.read_at',
      'orgs.currency',
      'orgs.name',
      'orgs.timezone',
      'profiles.avatar_path',
      'profiles.email_notifications',
      'profiles.full_name',
      'profiles.timezone',
      'project_labels.colour',
      'project_labels.name',
      'project_members.role',
      'project_statuses.category',
      'project_statuses.colour',
      'project_statuses.name',
      'project_statuses.position',
      'projects.archived_at',
      'projects.colour',
      'projects.key',
      'projects.name',
      'tasks.assignee_membership_id',
      'tasks.deleted_at',
      'tasks.description_mentions',
      'tasks.due_date',
      'tasks.position',
      'tasks.priority',
      'tasks.status_id',
      'tasks.title',
      'write_rejections.dismissed_at',
    ].sort())
  })

  it('to delete cover only links, statuses, labels and files', async () => {
    const rows = await sql`select t from unnest(${tables}::text[]) t
      where has_table_privilege('authenticated', 'public.' || t, 'delete')`
    expect(rows.map((r) => r.t as string).sort()).toEqual([
      ...['attachments', 'department_members', 'project_labels', 'project_members'],
      ...['project_statuses', 'task_labels'],
    ])
  })

  it('to read leave out the server-only tables and columns', async () => {
    const rows = await sql`
      select c.relname || '.' || a.attname as col
      from pg_class c join pg_attribute a on a.attrelid = c.oid
      where c.relnamespace = 'public'::regnamespace and c.relname = any(${tables})
        and a.attnum > 0 and not a.attisdropped
        and not has_column_privilege('authenticated', c.oid, a.attnum, 'select')`
    const closed = rows.map((r) => r.col as string)
    expect(closed.filter((c) => !serverOnly.includes(c.split('.')[0]!)).sort()).toEqual([
      'invitations.invited_by_membership_id',
      'invitations.token_hash',
      'memberships.deactivated_at',
      'audit_events.synced',
      'notifications.emailed_at',
      'notifications.synced',
      'projects.next_number',
      'task_events.synced',
    ].sort())
    for (const table of serverOnly) {
      expect(await attempt(users.admin, (tx) => tx`select from ${tx(table)}`)).toBe(DENIED)
    }
    for (const id of [users.admin, users.hr]) {
      expect(await attempt(id, (tx) => tx`select token_hash from invitations`)).toBe(DENIED)
    }
  })

  it('hide from colleagues when somebody was deactivated', async () => {
    const former = memberships.formerAdmin
    for (const id of [users.member, users.admin]) {
      expect(await attempt(id, (tx) => tx`select status from memberships where id = ${former}`)).toBe(1)
      for (const run of [
        (tx) => tx`select deactivated_at from memberships`,
        (tx) => tx`select * from memberships`,
        (tx) => tx`select id from memberships where deactivated_at > '2000-01-01'`,
        (tx) => tx`select synced from audit_events`,
      ] satisfies Run[]) {
        expect(await attempt(id, run)).toBe(DENIED)
      }
    }
  })

  it('are all closed to anon', async () => {
    const rows = await sql`select t, p from unnest(${tables}::text[]) t,
      unnest(array['select', 'insert', 'update']) p
      where has_any_column_privilege('anon', 'public.' || t, p)
        or has_table_privilege('anon', 'public.' || t, 'delete')`
    expect([...rows]).toEqual([])
  })

  it('do not let anyone call the policy helpers directly', async () => {
    const functions = await sql`select p.proname, p.prosecdef, p.proconfig,
        has_function_privilege('anon', p.oid, 'execute') as anon
      from pg_proc p where p.pronamespace = to_regnamespace('private')`
    expect(functions.length).toBeGreaterThan(0)
    for (const f of functions) {
      expect(f).toMatchObject({ prosecdef: true, proconfig: ['search_path=""'], anon: false })
    }
    expect(await attempt(users.admin, (tx) => tx`select private.my_org_ids()`)).toBe(DENIED)
  })
})
