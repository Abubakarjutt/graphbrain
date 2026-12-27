import { randomUUID } from 'node:crypto'
import type { RejectionCode, WriteOp } from '@graphbrain/domain'
import type { Sql, TransactionSql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyTransaction, type WriteResult } from '../src/write/apply'
import { addMember, type Person } from './helpers/app'
import { as, attempt, DENIED, readable, withClaims } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import {
  addProject,
  addProjectMember,
  CONTENT,
  insertRow,
  PROJECT_TABLES,
  type TestProject,
} from './helpers/projects'
import { syncAs, type Device } from './helpers/syncClient'

/*
 * Who may read and change what in a project: section 4 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md, for the sync streams, for
 * row-level security, and for the write API as far as tasks, their comments and descriptions
 * go (the rest is in projects.write.test.ts). Copied from the spec by hand, not taken from packages/domain.
 */

// Everybody but the outsider is in one company.
// On both projects. The guest manager has the role and the permission, which count for nothing.
const inside = ['manager', 'unpermitted', 'member', 'guest', 'guestManager'] as const
const without = ['hr', 'colleague', 'removed', 'deactivated', 'outsider'] as const
const everybody = ['admin', ...inside, ...without] as const
type Who = (typeof everybody)[number]

let orgId: string
const people = {} as Record<Who, Person>
let newcomer: Person // on neither project, with the permission
type Prepared = TestProject & {
  /** Made by the guest, nobody's. `loose` is untouched; the manager added something to the next three. */
  loose: string
  touched: string
  withFile: string
  withSubtask: string
  /** The guest made these and a subtask of each. Somebody else has that, or added to it. */
  subtaskGiven: string
  subtaskWithComment: string
  subtaskWithFile: string
  binned: string
  /** The member's, made by the manager and untouched. */
  given: string
  /** Below `task`, made by the manager, nobody's. */
  managersSubtask: string
  /** Below `task`, made by the member and given to the guest. */
  givenAway: string
  /** The member's, in the bin. */
  binnedOfMember: string
  file: string
}
let open: Prepared
let archived: Prepared
let elsewhere: TestProject // only the colleague is on it

const devices: Device[] = []
async function deviceOf(person: Person) {
  const device = await syncAs(person)
  devices.push(device)
  await device.waitForSync()
  return device
}
afterAll(async () => {
  await Promise.all(devices.map((device) => device.close()))
  await sql.end()
})

const ids = async (device: Device, table: string) => (await device.rows(table)).map((r) => r.id)
const allow = (person: Person) =>
  sql`update memberships set can_manage_projects = true where id = ${person.membershipId}`
const removeFrom = (projectId: string, person: Person) =>
  sql`delete from project_members where project_id = ${projectId} and membership_id = ${person.membershipId}`
const stored = async (table: string, projectIds: string[], userId?: string) =>
  (await sql`select id from ${sql(table)}
    where ${sql(table === 'projects' ? 'id' : 'project_id')} in ${sql(projectIds)}
      ${userId ? sql`and user_id = ${userId}` : sql``}`)
    .map((r) => r.id as string)
    .sort()

/** The guest made everything in it, and the member has the first task. */
async function prepare(): Promise<Prepared> {
  const { manager, unpermitted, member, guest, guestManager, removed, deactivated } = people
  const project = await addProject(
    orgId,
    guest,
    [
      ...[manager, unpermitted, guestManager].map((one): [Person, 'manager'] => [one, 'manager']),
      ...[member, guest, removed, deactivated].map((one): [Person] => [one]),
    ],
    member,
  )
  const below = { org_id: orgId, project_id: project.id }
  const task = (values: Record<string, unknown> = {}) =>
    insertRow('tasks', {
      ...{ ...below, title: 'Another', status_id: project.todo, position: 'Y' },
      ...{ created_by_membership_id: guest.membershipId, ...values },
    })
  const touched = await task()
  await insertRow('comments', {
    ...{ ...below, task_id: touched, author_membership_id: manager.membershipId, body: 'Seen' },
  })
  const [file] = await sql`select id from attachments where project_id = ${project.id}`
  const [withFile, withSubtask] = [await task(), await task()]
  const attach = (task_id: string) => {
    const id = randomUUID()
    return insertRow('attachments', {
      ...{ ...below, id, task_id, name: 'c.txt', size: 1, mime_type: 'text/plain' },
      uploader_membership_id: manager.membershipId,
      path: `${orgId}/${project.id}/${task_id}/${id}`,
    })
  }
  await attach(withFile)
  const byManager = { created_by_membership_id: manager.membershipId }
  const ofMember = { assignee_membership_id: member.membershipId }
  await task({ ...byManager, parent_id: withSubtask })
  const given = await task({ ...byManager, ...ofMember })
  const managersSubtask = await task({ ...byManager, parent_id: project.task })
  const givenAway = await task({
    ...{ parent_id: project.task, created_by_membership_id: member.membershipId },
    assignee_membership_id: guest.membershipId,
  })
  const binnedOfMember = await task({ ...ofMember, deleted_at: new Date() })
  const [subtaskGiven, subtaskWithComment, subtaskWithFile] = [await task(), await task(), await task()]
  await task({ parent_id: subtaskGiven, ...ofMember })
  await insertRow('comments', {
    ...{ ...below, task_id: await task({ parent_id: subtaskWithComment }), body: 'Seen' },
    author_membership_id: manager.membershipId,
  })
  await attach(await task({ parent_id: subtaskWithFile }))
  const loose = await task()
  const binned = await task({ deleted_at: new Date() })
  await removeFrom(project.id, removed)
  return {
    ...{ ...project, loose, touched, withFile, withSubtask, binned, file: file!.id },
    ...{ subtaskGiven, subtaskWithComment, subtaskWithFile },
    ...{ given, managersSubtask, givenAway, binnedOfMember },
  }
}

beforeAll(async () => {
  const founder = await createUser(uniqueEmail('admin'))
  const company = await createOrg(founder.id)
  orgId = company.orgId
  people.admin = { ...founder, membershipId: company.membershipId }
  for (const who of ['manager', 'unpermitted', 'member', 'colleague', 'removed'] as const) {
    people[who] = await addMember(orgId, 'member')
  }
  people.guest = await addMember(orgId, 'guest')
  people.guestManager = await addMember(orgId, 'guest')
  people.hr = await addMember(orgId, 'hr')
  // Even as an admin with the permission.
  people.deactivated = await addMember(orgId, 'admin')
  newcomer = await addMember(orgId, 'member')
  await allow(newcomer)
  for (const who of ['manager', 'guestManager', 'colleague', 'removed', 'deactivated'] as const) {
    await allow(people[who])
  }
  open = await prepare()
  archived = await prepare()
  await sql`update projects set archived_at = now() where id = ${archived.id}`
  elsewhere = await addProject(orgId, people.colleague, [[people.colleague, 'manager']])
  await sql`update memberships set status = 'deactivated' where id = ${people.deactivated.membershipId}`

  const outsider = await createUser(uniqueEmail('outsider'))
  const other = await createOrg(outsider.id)
  people.outsider = { ...outsider, membershipId: other.membershipId }
}, 60_000)

/** The projects of the company that this person may read. */
const readableProjects = (who: Who) =>
  who === 'admin'
    ? [open.id, archived.id, elsewhere.id]
    : (inside as readonly string[]).includes(who)
      ? [open.id, archived.id]
      : who === 'colleague'
        ? [elsewhere.id]
        : []

/** Guests see everything in their projects but the history of tasks. */
const contentOf = (who: Who, table: string, projects: string[]) =>
  who.startsWith('guest') && table === 'task_events' ? Promise.resolve([]) : stored(table, orNone(projects))

const NONE = [randomUUID()]
const orNone = (projects: string[]) => (projects.length ? projects : NONE)

describe('reading through row-level security', () => {
  it.each(everybody)('%s', async (who) => {
    const { id } = people[who]
    const projects = orNone(readableProjects(who))
    for (const table of PROJECT_TABLES) {
      expect(await readable(id, table), table).toEqual(
        table === 'notifications'
          ? await stored(table, projects, id)
          : await contentOf(who, table, projects),
      )
    }
  })

  it('has rows to hide in every table', async () => {
    for (const table of PROJECT_TABLES) {
      expect((await stored(table, [open.id])).length, table).toBeGreaterThan(0)
      expect((await stored(table, [archived.id])).length, table).toBeGreaterThan(0)
    }
    for (const who of ['removed', 'deactivated'] as const) {
      expect((await stored('notifications', [open.id], people[who].id)).length).toBeGreaterThan(0)
    }
  })

  it('a session without a user reads nothing', async () => {
    for (const table of PROJECT_TABLES) {
      const rows = await sql.begin(async (tx) => {
        await tx`set local role authenticated`
        return tx`select id from ${tx(table)}`
      })
      expect(rows, table).toHaveLength(0)
    }
  })

  it('a guest reads the people of their projects', async () => {
    const people = await as(guestId(), (tx) => tx`select id from memberships`)
    expect(people.map((r) => r.id).sort()).toEqual(guestSees())
  })
})

const guestId = () => people.guest.id
const guestSees = () =>
  [...inside, 'deactivated' as const].map((who) => people[who].membershipId).sort()

describe('streams', () => {
  it.each(everybody)('%s', async (who) => {
    const person = people[who]
    const device = await deviceOf(person)
    const projects = readableProjects(who)
    const onIt = projects.filter((id) => who !== 'admin' && id !== archived.id)
    const check = async (content: string[], when: string) => {
      for (const table of ['projects', 'project_members']) {
        expect(await ids(device, table), `${table} ${when}`).toEqual(await stored(table, orNone(projects)))
      }
      for (const table of CONTENT) {
        expect(await ids(device, table), `${table} ${when}`).toEqual(await contentOf(who, table, content))
      }
      expect(await ids(device, 'notifications'), when).toEqual(
        await stored('notifications', orNone(projects), person.id),
      )
      // Whatever it is called, and also outside these tables.
      const received = (await device.received()).map((r) => r.data).join()
      for (const { id } of [open, archived, elsewhere]) {
        // Admins receive the audit log, and it names every project.
        if (!projects.includes(id)) expect(received, when).not.toContain(id)
      }
    }
    await check(onIt, 'by itself')

    for (const { id, task } of [open, archived, elsewhere]) {
      await device.subscribe('project_open', { project_id: id })
      await device.subscribe('task_history', { task_id: task })
    }
    await device.waitForSync()
    await check(projects, 'after asking for all of them')
  }, 60_000)

  it('a made-up request gives nothing', async () => {
    for (const who of ['colleague', 'outsider'] as const) {
      const device = await deviceOf(people[who])
      const odd = [
        ...[null, {}, { project_id: null }, { project_id: '' }, { project_id: '%' }],
        ...[{ project_id: [open.id] }, { project_id: { id: open.id } }],
        ...[{ project_id: `${open.id}' or '1'='1` }, { project_id: open.id.toUpperCase() }],
        { project_id: open.id, user_id: people.admin.id, as_staff: open.id, as_admin: open.id },
      ]
      for (const parameters of odd) await device.subscribe('project_open', parameters)
      await device.subscribe('task_history', { task_id: open.task, project_id: open.id })
      await device.waitForSync()
      // Also after a change in the project.
      await sql`update tasks set position = position where id = ${open.task}`
      await device.waitForSync()
      expect((await device.received()).filter((r) => r.data.includes(open.id))).toEqual([])
    }
  }, 60_000)

  it('a guest receives the people of their projects, with the same columns as others', async () => {
    const [guest, member] = [await deviceOf(people.guest), await deviceOf(people.member)]
    const rows = await guest.rows('memberships')
    expect(rows.map((r) => r.id)).toEqual(guestSees())
    const full = await member.rows('memberships')
    expect(rows).toEqual(full.filter((r) => rows.some((mine) => mine.id === r.id)))
    expect(rows.find((r) => r.id === people.manager.membershipId)).toMatchObject({ can_manage_projects: 1 })
  })

  it('events older than 90 days come only with the history of the task', async () => {
    const project = await addProject(orgId, people.member, [[people.member]])
    const [old] = await sql`update task_events set synced = false
      where id = (select id from task_events where task_id = ${project.task} limit 1) returning id`
    const device = await deviceOf(people.member)
    const events = () => ids(device, 'task_events')
    const count = (await events()).length
    expect(count).toBeGreaterThan(0)
    expect(await events()).not.toContain(old!.id)
    await device.subscribe('project_open', { project_id: project.id })
    await device.waitForSync()
    expect(await events()).toHaveLength(count)
    await device.subscribe('task_history', { task_id: project.task })
    await device.waitForSync()
    expect(await events()).toContain(old!.id)
    expect(await events()).toHaveLength(count + 1)
  })

  it('notifications older than 90 days leave', async () => {
    const person = await addMember(orgId, 'member')
    await addProject(orgId, person, [[person]])
    const device = await deviceOf(person)
    expect(await ids(device, 'notifications')).toHaveLength(1)
    await sql`update notifications set synced = false where user_id = ${person.id}`
    await device.waitForSync()
    expect(await ids(device, 'notifications')).toEqual([])
  })
})

describe('changes in access, at the next sync', () => {
  async function setUp() {
    const person = await addMember(orgId, 'member')
    const project = await addProject(orgId, person, [[person], [people.manager, 'manager']], person)
    const device = await deviceOf(person)
    await device.subscribe('project_open', { project_id: project.id })
    await device.subscribe('task_history', { task_id: project.task })
    await device.waitForSync()
    expect(await ids(device, 'tasks')).toHaveLength(2)
    expect(await ids(device, 'notifications')).not.toHaveLength(0)
    const left = async () => {
      await device.goOnline()
      await device.waitForSync()
      return (await device.received()).filter((r) => r.data.includes(project.id))
    }
    await device.goOffline()
    return { person, project, device, left }
  }

  it('removed from the project, and added again', async () => {
    const { person, project, device, left } = await setUp()
    await removeFrom(project.id, person)
    expect(await left()).toEqual([])
    await addProjectMember(orgId, project.id, person)
    await device.waitForSync()
    expect(await ids(device, 'tasks')).toHaveLength(2)
  })

  it('deactivated', async () => {
    const { person, left } = await setUp()
    await sql`update memberships set status = 'deactivated' where id = ${person.membershipId}`
    expect(await left()).toEqual([])
  })

  it('an admin who becomes a member', async () => {
    const boss = await addMember(orgId, 'admin')
    const device = await deviceOf(boss)
    await device.subscribe('project_open', { project_id: open.id })
    await device.waitForSync()
    expect(await ids(device, 'tasks')).toEqual(await stored('tasks', [open.id]))
    await sql`update memberships set role = 'member' where id = ${boss.membershipId}`
    await device.waitForSync()
    expect((await device.received()).filter((r) => r.data.includes(open.id))).toEqual([])
  })

  it.each(['member', 'admin'] as const)('%s who becomes a guest: only the history leaves', async (role) => {
    const person = await addMember(orgId, role)
    const project = await addProject(orgId, person, [[person]])
    const device = await deviceOf(person)
    await device.subscribe('project_open', { project_id: project.id })
    await device.subscribe('task_history', { task_id: project.task })
    await device.waitForSync()
    const events = await stored('task_events', [project.id])
    expect(await ids(device, 'task_events')).toEqual(events)
    expect(events.length).toBeGreaterThan(0)

    await device.goOffline()
    await sql`update memberships set role = 'guest' where id = ${person.membershipId}`
    await device.goOnline()
    await device.waitForSync()
    expect((await device.received()).filter((r) => r.table === 'task_events')).toEqual([])
    expect(await readable(person.id, 'task_events')).toEqual([])
    for (const table of CONTENT.filter((one) => one !== 'task_events')) {
      expect(await ids(device, table), table).toEqual(await stored(table, [project.id]))
    }
  })

  it('archiving takes the content, restoring brings it back', async () => {
    const person = await addMember(orgId, 'member')
    const project = await addProject(orgId, person, [[person]])
    const device = await deviceOf(person)
    await sql`update projects set archived_at = now() where id = ${project.id}`
    await device.waitForSync()
    expect(await device.rows('projects')).toEqual([
      expect.objectContaining({ id: project.id, archived_at: expect.any(String) }),
    ])
    for (const table of CONTENT) expect(await ids(device, table), table).toEqual([])
    await sql`update projects set archived_at = null where id = ${project.id}`
    await device.waitForSync()
    for (const table of CONTENT) {
      expect(await ids(device, table), table).toEqual(await stored(table, [project.id]))
    }
  })
})

type Cell = {
  by: readonly Who[]
  run: (tx: TransactionSql, p: Prepared, me: Person) => PromiseLike<{ count: number }>
  /** Row-level security cannot tell restoring from other changes: the write API refuses those. */
  whenArchived?: true
}
const managers: readonly Who[] = ['admin', 'manager']
const all: readonly Who[] = ['admin', ...inside]
const nobody: readonly Who[] = []

const add = (tx: TransactionSql, table: string, p: Prepared, values: Record<string, unknown>) => {
  const row = { id: randomUUID(), org_id: orgId, project_id: p.id, ...values }
  return tx`insert into ${tx(table)} ${tx(row as Record<string, string>)}`
}
const addTask = (tx: TransactionSql, p: Prepared, me: Person, values: Record<string, unknown> = {}) =>
  add(tx, 'tasks', p, {
    ...{ title: 'New', status_id: p.todo, position: 'Z', created_by_membership_id: me.membershipId },
    ...values,
  })
const addText = (tx: TransactionSql, p: Prepared, task: string, author: Person) =>
  add(tx, 'task_updates', p, { task_id: task, data: 'AAA=', author_membership_id: author.membershipId })
const addComment = (tx: TransactionSql, p: Prepared, author: Person) =>
  add(tx, 'comments', p, { task_id: p.task, body: 'Hi', author_membership_id: author.membershipId })
const fileOf = (p: Prepared, task: string, uploader: Person, id: string) => ({
  ...{ task_id: task, uploader_membership_id: uploader.membershipId, name: 'b.txt', size: 1 },
  ...{ mime_type: 'text/plain', path: `${orgId}/${p.id}/${task}/${id}` },
})
const addFile = (tx: TransactionSql, p: Prepared, uploader: Person) => {
  const id = randomUUID()
  return add(tx, 'attachments', p, { id, ...fileOf(p, p.task, uploader, id) })
}
const attachTo = async (tx: TransactionSql, p: Prepared, task: string, uploader: Person) => {
  const id = randomUUID()
  await add(tx, 'attachments', p, { id, ...fileOf(p, task, uploader, id) })
  return id
}
const edit = (tx: TransactionSql, id: string) => tx`update tasks set title = 'New', priority = 'high',
  due_date = '2027-01-31', position = 'a', description_mentions = '["x"]' where id = ${id}`
const assign = (tx: TransactionSql, id: string, to: string | null) =>
  tx`update tasks set assignee_membership_id = ${to} where id = ${id}`
const bin = (tx: TransactionSql, id: string) => tx`update tasks set deleted_at = now() where id = ${id}`

// `task` is the member's, with a subtask that is nobody's. `loose` and `touched` are nobody's
// either, and somebody else commented on `touched`. The guest made all of them.
const cells: Record<string, Cell> = {
  'change the settings': {
    by: managers,
    run: (tx, p) => tx`update projects set name = 'New', key = 'NEW', colour = 'red' where id = ${p.id}`,
    whenArchived: true,
  },
  'archive and restore': {
    by: managers,
    run: (tx, p) => tx`update projects set archived_at = null where id = ${p.id}`,
    whenArchived: true,
  },
  'delete the project': { by: nobody, run: (tx, p) => tx`delete from projects where id = ${p.id}` },
  'add a person': {
    by: managers,
    run: (tx, p) =>
      add(tx, 'project_members', p, { membership_id: newcomer.membershipId, role: 'member' }),
  },
  'add themselves as manager': {
    by: ['admin'], // the others are on it already, or may not
    run: (tx, p, me) =>
      tx`insert into project_members ${tx({
        ...{ id: randomUUID(), org_id: orgId, project_id: p.id },
        ...{ membership_id: me.membershipId, role: 'manager' },
      })} on conflict (org_id, project_id, membership_id) do nothing`,
  },
  'make somebody who has the permission a manager': {
    by: managers,
    run: async (tx, p) => {
      const id = randomUUID()
      await add(tx, 'project_members', p, { id, membership_id: newcomer.membershipId, role: 'member' })
      return tx`update project_members set role = 'manager' where id = ${id}`
    },
  },
  'add somebody who has the permission as manager': {
    by: managers,
    run: (tx, p) =>
      add(tx, 'project_members', p, { membership_id: newcomer.membershipId, role: 'manager' }),
  },
  'make somebody without the permission a manager': {
    by: nobody,
    run: (tx, p) => tx`update project_members set role = 'manager'
      where project_id = ${p.id} and membership_id = ${people.member.membershipId}`,
  },
  'add somebody without the permission as manager': {
    by: nobody,
    run: (tx, p) =>
      add(tx, 'project_members', p, { membership_id: people.hr.membershipId, role: 'manager' }),
  },
  'make a guest who has the permission a manager': {
    by: nobody,
    // Stored as one already, as when a manager becomes a guest. Nobody can write it again.
    run: (tx, p) => tx`update project_members set role = 'manager'
      where project_id = ${p.id} and membership_id = ${people.guestManager.membershipId}`,
  },
  'make a manager a member': {
    by: managers,
    run: (tx, p) => tx`update project_members set role = 'member'
      where project_id = ${p.id} and membership_id = ${people.guestManager.membershipId}`,
  },
  'remove a person': {
    by: managers,
    run: (tx, p) => tx`delete from project_members
      where project_id = ${p.id} and membership_id = ${people.member.membershipId}`,
  },
  'add a status': {
    by: managers,
    run: (tx, p) =>
      add(tx, 'project_statuses', p, { name: 'New', category: 'finished', colour: 'red', position: 'Z' }),
  },
  'change a status': {
    by: managers,
    run: (tx, p) => tx`update project_statuses set name = 'New', category = 'in_progress',
      colour = 'red', position = 'Z' where id = ${p.done}`,
  },
  'delete a status': { by: managers, run: (tx, p) => tx`delete from project_statuses where id = ${p.done}` },
  'add a label': {
    by: managers,
    run: (tx, p) => add(tx, 'project_labels', p, { name: 'New', colour: 'red' }),
  },
  'change a label': {
    by: managers,
    run: (tx, p) => tx`update project_labels set name = 'New', colour = 'blue' where id = ${p.label}`,
  },
  'delete a label': { by: managers, run: (tx, p) => tx`delete from project_labels where id = ${p.label}` },

  'create a task for nobody': { by: all, run: (tx, p, me) => addTask(tx, p, me) },
  'create a task for themselves': {
    by: all,
    run: (tx, p, me) => addTask(tx, p, me, { assignee_membership_id: me.membershipId }),
  },
  'create a task for somebody else': {
    by: managers,
    run: (tx, p, me) => {
      const other = me === people.member ? people.guest : people.member
      return addTask(tx, p, me, { assignee_membership_id: other.membershipId })
    },
  },
  'create a task in the name of somebody else': {
    by: nobody,
    run: (tx, p, me) => addTask(tx, p, me === people.manager ? people.guest : people.manager),
  },
  'add a subtask for anybody to the task of the member': {
    by: [...managers, 'member'],
    run: (tx, p, me) =>
      addTask(tx, p, me, { parent_id: p.task, assignee_membership_id: people.guest.membershipId }),
  },
  'edit the task of the member': { by: [...managers, 'member'], run: (tx, p) => edit(tx, p.task) },
  'move the task of the member to another status': {
    by: [...managers, 'member'],
    run: (tx, p) => tx`update tasks set status_id = ${p.done} where id = ${p.task}`,
  },
  'reassign the task of the member': {
    by: managers,
    run: (tx, p) => assign(tx, p.task, people.guest.membershipId),
  },
  'unassign the task of the member': { by: managers, run: (tx, p) => assign(tx, p.task, null) },
  'edit a subtask of the member': {
    by: [...managers, 'member', 'guest'], // the guest made it, and it is nobody's
    run: (tx, p) => edit(tx, p.subtask),
  },
  'give a subtask of the member to somebody': {
    by: [...managers, 'member'],
    run: (tx, p) => assign(tx, p.subtask, newcomer.membershipId),
  },
  'edit a task that is nobody’s': { by: [...managers, 'guest'], run: (tx, p) => edit(tx, p.loose) },
  'pick up a task': { by: all, run: (tx, p, me) => assign(tx, p.loose, me.membershipId) },
  'give a task that is nobody’s to somebody else': {
    by: managers,
    run: (tx, p, me) =>
      assign(tx, p.loose, (me === people.member ? people.guest : people.member).membershipId),
  },
  'delete an untouched task': { by: [...managers, 'guest'], run: (tx, p) => bin(tx, p.loose) },
  'delete a task somebody commented on': { by: managers, run: (tx, p) => bin(tx, p.touched) },
  'delete a task somebody attached a file to': { by: managers, run: (tx, p) => bin(tx, p.withFile) },
  'delete a task somebody added a subtask to': { by: managers, run: (tx, p) => bin(tx, p.withSubtask) },
  'delete a task with a subtask that somebody else has': {
    by: managers,
    run: (tx, p) => bin(tx, p.subtaskGiven),
  },
  'delete a task with a subtask somebody commented on': {
    by: managers,
    run: (tx, p) => bin(tx, p.subtaskWithComment),
  },
  'delete a task with a subtask somebody attached a file to': {
    by: managers,
    run: (tx, p) => bin(tx, p.subtaskWithFile),
  },
  'delete their task that somebody else made': { by: managers, run: (tx, p) => bin(tx, p.given) },
  'delete a subtask of their task that somebody else made': {
    by: managers,
    run: (tx, p) => bin(tx, p.managersSubtask),
  },
  'delete a subtask they made and gave away': { by: managers, run: (tx, p) => bin(tx, p.givenAway) },
  'delete a task that somebody else has': { by: managers, run: (tx, p) => bin(tx, p.task) },
  'restore a task': {
    by: managers,
    run: (tx, p) => tx`update tasks set deleted_at = null where id = ${p.binned}`,
  },
  'delete a task for good': { by: nobody, run: (tx, p) => tx`delete from tasks where id = ${p.loose}` },
  'label the task of the member': {
    by: [...managers, 'member'],
    run: async (tx, p) => {
      const label = randomUUID()
      // Only managers can add one, and the link of the first label exists.
      await tx`reset role`
      await add(tx, 'project_labels', p, { id: label, name: 'More', colour: 'red' })
      await tx`set local role authenticated`
      return add(tx, 'task_labels', p, { task_id: p.task, label_id: label })
    },
  },
  'take a label off the task of the member': {
    by: [...managers, 'member'],
    run: (tx, p) => tx`delete from task_labels where task_id = ${p.task}`,
  },
  'label a task that is nobody’s': {
    by: managers,
    run: (tx, p) => add(tx, 'task_labels', p, { task_id: p.loose, label_id: p.label }),
  },

  'write in the description of the task of the member': {
    by: [...managers, 'member'],
    run: (tx, p, me) => addText(tx, p, p.task, me),
  },
  'write in the description of a task that is nobody’s': {
    by: [...managers, 'guest'],
    run: (tx, p, me) => addText(tx, p, p.loose, me),
  },
  // Only the write API stops a manager.
  'label a task of the member in the bin': {
    by: managers,
    run: (tx, p) => add(tx, 'task_labels', p, { task_id: p.binnedOfMember, label_id: p.label }),
  },
  'write in the description of a task of the member in the bin': {
    by: managers,
    run: (tx, p, me) => addText(tx, p, p.binnedOfMember, me),
  },
  'write in the description of a task of nobody in the bin': {
    by: managers,
    run: (tx, p, me) => addText(tx, p, p.binned, me),
  },
  'write in a description in the name of somebody else': {
    by: nobody,
    run: (tx, p, me) => addText(tx, p, p.task, me === people.member ? people.guest : people.member),
  },
  'change what was written in a description': {
    by: nobody,
    run: (tx, p) => tx`update task_updates set data = 'BBB=' where task_id = ${p.task}`,
  },
  'delete what was written in a description': {
    by: nobody,
    run: (tx, p) => tx`delete from task_updates where task_id = ${p.task}`,
  },

  'comment': { by: all, run: (tx, p, me) => addComment(tx, p, me) },
  'comment on a task in the bin': {
    by: nobody,
    run: (tx, p, me) => addComment(tx, { ...p, task: p.binned }, me),
  },
  'comment in the name of somebody else': {
    by: nobody,
    run: (tx, p, me) => addComment(tx, p, me === people.member ? people.guest : people.member),
  },
  'edit the comment of the guest': {
    by: ['guest'],
    run: (tx, p) => tx`update comments set body = 'New', edited_at = now() where id = ${p.comment}`,
  },
  'delete the comment of the guest': {
    by: [...managers, 'guest'],
    run: (tx, p) => tx`update comments set body = '', deleted_at = now() where id = ${p.comment}`,
  },
  'delete a comment for good': {
    by: nobody,
    run: (tx, p) => tx`delete from comments where id = ${p.comment}`,
  },
  'attach a file': { by: all, run: (tx, p, me) => addFile(tx, p, me) },
  'attach a file in the name of somebody else': {
    by: nobody,
    run: (tx, p, me) => addFile(tx, p, me === people.member ? people.guest : people.member),
  },
  'remove the file of the guest': {
    by: [...managers, 'guest'],
    run: (tx, p) => tx`delete from attachments where id = ${p.file}`,
  },
  'attach a file to a task in the bin': {
    by: nobody,
    run: (tx, p, me) => addFile(tx, { ...p, task: p.binned }, me),
  },
  'remove their own file from a task in the bin': {
    by: nobody,
    run: async (tx, p, me) => {
      const id = await attachTo(tx, p, p.loose, me)
      await tx`reset role`
      await tx`update tasks set deleted_at = now() where id = ${p.loose}`
      await tx`set local role authenticated`
      return tx`delete from attachments where id = ${id}`
    },
  },

  'choose the number of a task': {
    by: nobody,
    run: (tx, p) => tx`update tasks set number = 99 where id = ${p.task}`,
  },
  'write history': {
    by: nobody,
    run: (tx, p) => add(tx, 'task_events', p, { task_id: p.task, field: 'title' }),
  },
  'notify somebody': {
    by: nobody,
    run: (tx, p) => add(tx, 'notifications', p, { user_id: people.member.id, type: 'added' }),
  },
}

describe('writing through row-level security', () => {
  describe.each(Object.entries(cells))('%s', (_, { by, run, whenArchived }) => {
    it.each(everybody)('%s', async (who) => {
      const me = people[who]
      const result = await attempt(me.id, (tx) => run(tx, open, me))
      if (by.includes(who)) expect(result).toBeGreaterThan(0)
      else expect([0, DENIED]).toContain(result)
    })

    it('in an archived project', async () => {
      for (const who of everybody) {
        const result = await attempt(people[who].id, (tx) => run(tx, archived, people[who]))
        if (whenArchived && by.includes(who)) expect(result, who).toBeGreaterThan(0)
        else expect([0, DENIED], who).toContain(result)
      }
    })
  })

  describe('a deleted comment', () => {
    /** As the server itself. Never commits. */
    const asServer = (run: (tx: TransactionSql) => Promise<unknown>) =>
      sql.begin(async (tx) => {
        await run(tx)
        throw new Error('allowed')
      })
    const remove = (tx: TransactionSql, id: string, body: string) =>
      tx`update comments set body = ${body}, deleted_at = now() where id = ${id}`

    it('has no text left, whoever deletes it', async () => {
      const broken = { code: '23514' }
      for (const body of ['Hello', 'Written by the manager']) {
        const run = async (tx: TransactionSql) => remove(tx, open.comment, body)
        for (const who of managers) expect(await attempt(people[who].id, run), who).toBe(DENIED)
        await expect(attempt(people.guest.id, run)).rejects.toMatchObject(broken)
        await expect(asServer(run)).rejects.toMatchObject(broken)
      }
    })

    it('does not come back', async () => {
      const revive = (id: string) => async (tx: TransactionSql) => {
        await remove(tx, id, '')
        return tx`update comments set body = 'Back', deleted_at = null where id = ${id}`
      }
      // The author does not find it any more.
      expect(await attempt(people.guest.id, revive(open.comment))).toBe(0)
      // A manager finds every comment, also their own.
      const own = await insertRow('comments', {
        ...{ org_id: orgId, project_id: open.id, task_id: open.task, body: 'Mine' },
        author_membership_id: people.manager.membershipId,
      })
      const refused = { code: 'P0001', message: 'invalid' }
      await expect(attempt(people.manager.id, revive(own))).rejects.toMatchObject(refused)
      await expect(asServer(revive(own))).rejects.toMatchObject(refused)
      await sql`delete from comments where id = ${own}`
    })
  })

  it.each(['2020-01-01', '2100-01-01'])('the database says when a task went to the bin, not %s', async (chosen) => {
    const { guest } = people
    const undo = new Error('undo')
    const run = as(guest.id, async (tx) => {
      const before = Date.now()
      const addMine = async (values: Record<string, string>) => {
        const id = randomUUID()
        await addTask(tx, open, guest, { id, ...values })
        return id
      }
      const parent = await addMine({ assignee_membership_id: guest.membershipId })
      const earlier = await addMine({ parent_id: parent })
      const later = await addMine({ parent_id: parent })
      const setDeleted = (id: string, at: string | null) =>
        tx`update tasks set deleted_at = ${at} where id = ${id}`
      const at = async (id: string) =>
        (await tx`select deleted_at from tasks where id = ${id}`)[0]!.deleted_at as Date | null

      await setDeleted(earlier, chosen)
      await setDeleted(parent, chosen)
      for (const id of [parent, earlier, later]) {
        expect(Math.abs((await at(id))!.getTime() - before)).toBeLessThan(60_000)
      }
      await tx`reset role`
      await setDeleted(parent, null)
      expect(await at(later)).toBeNull()
      // It went to the bin on its own, although in the same transaction.
      expect(await at(earlier)).not.toBeNull()
      throw undo
    })
    await expect(run).rejects.toBe(undo)
  })

  // Direct calls: other rules refuse most changes of such a task first.
  it('a task in the bin counts as nobody’s to edit', async () => {
    const ask = (task: string) =>
      withClaims(people.member.id, async (tx) => {
        const [row] = await tx`select private.is_my_task(${task}) as mine,
          private.can_edit_task(${task}) as fields, private.can_edit_task(${task}, true) as texts`
        return { ...row }
      })
    expect(await ask(open.task)).toEqual({ mine: true, fields: true, texts: true })
    expect(await ask(open.binnedOfMember)).toEqual({ mine: false, fields: false, texts: false })
  })

  it('a notification: only the person told can mark it read, while they see the project', async () => {
    const [mine] = await stored('notifications', [open.id], people.member.id)
    const mark = (who: Who, id: string) =>
      attempt(people[who].id, (tx) => tx`update notifications set read_at = now() where id = ${id}`)
    expect(await mark('member', mine!)).toBe(1)
    for (const who of everybody.filter((one) => one !== 'member')) expect(await mark(who, mine!)).toBe(0)
    const [theirs] = await stored('notifications', [open.id], people.removed.id)
    expect(await mark('removed', theirs!)).toBe(0)
    expect(
      await attempt(people.member.id, (tx) => tx`update notifications set emailed_at = now()`),
    ).toBe(DENIED)
  })

  it('email about unread items: everybody for themselves', async () => {
    const off = (id: string) =>
      attempt(people.guest.id, (tx) => tx`update profiles set email_notifications = false where id = ${id}`)
    expect(await off(people.guest.id)).toBe(1)
    expect(await off(people.member.id)).toBe(0)
  })

  it('nobody gives the permission to manage projects', async () => {
    for (const who of everybody) {
      const result = await attempt(people[who].id, (tx) => tx`update memberships
        set can_manage_projects = true where id = ${people.member.membershipId}`)
      expect(result, who).toBe(DENIED)
    }
  })
})

type ApiCell = {
  by: readonly Who[]
  /** For managers and members who are refused for another reason than their rights. */
  otherwise?: Partial<Record<Who, RejectionCode>>
  ops: (p: Prepared, me: Person) => WriteOp[]
}
const taskOp = (kind: WriteOp['op'], id: string, data?: Record<string, unknown>): WriteOp => ({
  ...{ op: kind, table: 'tasks', id, data },
})
const change = (id: string, data: Record<string, unknown>) => taskOp('PATCH', id, data)
const create = (p: Prepared, me: Person, data: Record<string, unknown> = {}) =>
  taskOp('PUT', randomUUID(), {
    ...{ org_id: orgId, project_id: p.id, title: 'New', status_id: p.todo, position: 'Z' },
    ...{ created_by_membership_id: me.membershipId, ...data },
  })
const to = (person: Person | null) => ({ assignee_membership_id: person?.membershipId ?? null })
const somebodyElse = (me: Person) => (me === people.member ? people.guest : people.member)
const notOnIt = { admin: 'not_on_project' } as const
const gone = Object.fromEntries(all.map((who) => [who, 'not_found' as const]))
const ofTask = (table: string, p: Prepared, task: string, by: Person, data: object): WriteOp => ({
  ...{ op: 'PUT', table, id: randomUUID() },
  data: {
    ...{ org_id: orgId, project_id: p.id, task_id: task, author_membership_id: by.membershipId },
    ...data,
  },
})
const write = (p: Prepared, task: string, by: Person) =>
  ofTask('task_updates', p, task, by, { data: 'AAA=' })
const comment = (p: Prepared, task: string, by: Person) => ofTask('comments', p, task, by, { body: 'Hi' })

const detach = (id: string): WriteOp => ({ op: 'DELETE', table: 'attachments', id })
const attach = (p: Prepared, task: string, by: Person): WriteOp => {
  const id = randomUUID()
  return {
    ...{ op: 'PUT', table: 'attachments', id },
    data: { org_id: orgId, project_id: p.id, ...fileOf(p, task, by, id) },
  }
}

const apiCells: Record<string, ApiCell> = {
  'create a task for nobody': { by: all, ops: (p, me) => [create(p, me)] },
  'create a task for themselves': {
    ...{ by: inside, otherwise: notOnIt, ops: (p, me) => [create(p, me, to(me))] },
  },
  'create a task for somebody else': {
    by: managers,
    ops: (p, me) => [create(p, me, to(somebodyElse(me)))],
  },
  'create a task in the name of somebody else': {
    by: nobody,
    ops: (p, me) => [create(p, somebodyElse(me))],
  },
  'add a subtask for anybody to the task of the member': {
    by: [...managers, 'member'],
    ops: (p, me) => [create(p, me, { parent_id: p.task, ...to(people.guest) })],
  },
  'edit the text of the task of the member': {
    by: [...managers, 'member'],
    ops: (p) => [change(p.task, { title: 'New' })],
  },
  'edit the other fields of the task of the member': {
    by: [...managers, 'member'],
    ops: (p) => [
      change(p.task, { status_id: p.done, priority: 'high', due_date: '2027-01-31', position: 'a' }),
    ],
  },
  'reassign the task of the member': { by: managers, ops: (p) => [change(p.task, to(people.guest))] },
  'unassign the task of the member': { by: managers, ops: (p) => [change(p.task, to(null))] },
  'edit the text of a subtask of the member': {
    by: [...managers, 'member', 'guest'], // the guest made it, and it is nobody's
    ops: (p) => [change(p.subtask, { title: 'New' })],
  },
  'edit the other fields of a subtask of the member': {
    by: [...managers, 'member'],
    ops: (p) => [change(p.subtask, { priority: 'high' })],
  },
  'give a subtask of the member to somebody': {
    by: [...managers, 'member'],
    ops: (p, me) => [change(p.subtask, to(somebodyElse(me)))],
  },
  'edit the text of a task that is nobody’s': {
    by: [...managers, 'guest'],
    ops: (p) => [change(p.loose, { title: 'New' })],
  },
  // Row-level security lets the guest do this, who made it.
  'edit the other fields of a task that is nobody’s': {
    by: managers,
    ops: (p) => [change(p.loose, { status_id: p.done })],
  },
  'pick up a task': {
    ...{ by: inside, otherwise: notOnIt, ops: (p, me) => [change(p.loose, to(me))] },
  },
  'give a task that is nobody’s to somebody else': {
    by: managers,
    ops: (p, me) => [change(p.loose, to(somebodyElse(me)))],
  },
  'pick up a task that is somebody’s': {
    by: ['manager', 'member'], // the member has it
    otherwise: notOnIt,
    ops: (p, me) => [change(p.task, to(me))],
  },
  'delete an untouched task': { by: [...managers, 'guest'], ops: (p) => [taskOp('DELETE', p.loose)] },
  'delete a task somebody commented on': { by: managers, ops: (p) => [taskOp('DELETE', p.touched)] },
  'delete a task somebody attached a file to': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.withFile)],
  },
  'delete a task somebody added a subtask to': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.withSubtask)],
  },
  'delete a task with a subtask that somebody else has': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.subtaskGiven)],
  },
  'delete a task with a subtask somebody commented on': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.subtaskWithComment)],
  },
  'delete a task with a subtask somebody attached a file to': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.subtaskWithFile)],
  },
  'delete their task that somebody else made': { by: managers, ops: (p) => [taskOp('DELETE', p.given)] },
  'delete a subtask of their task that somebody else made': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.managersSubtask)],
  },
  'delete a subtask they made and gave away': {
    by: managers,
    ops: (p) => [taskOp('DELETE', p.givenAway)],
  },
  'restore a task': { by: managers, ops: (p) => [change(p.binned, { deleted_at: null })] },
  'move a task in the bin to another status': {
    by: managers,
    otherwise: { unpermitted: 'not_found', member: 'not_found', guest: 'not_found', guestManager: 'not_found' },
    ops: (p) => [change(p.binnedOfMember, { status_id: p.done })],
  },
  'label a subtask of the member': {
    by: [...managers, 'member'],
    ops: (p) => [
      {
        ...{ op: 'PUT', table: 'task_labels', id: randomUUID() },
        data: { org_id: orgId, project_id: p.id, task_id: p.subtask, label_id: p.label },
      },
    ],
  },
  'label a task that is nobody’s': {
    by: managers,
    ops: (p) => [
      {
        ...{ op: 'PUT', table: 'task_labels', id: randomUUID() },
        data: { org_id: orgId, project_id: p.id, task_id: p.loose, label_id: p.label },
      },
    ],
  },
  'write in the description of the task of the member': {
    by: [...managers, 'member'],
    ops: (p, me) => [write(p, p.task, me)],
  },
  'write in the description of a subtask of the member': {
    by: [...managers, 'member', 'guest'], // the guest made it, and it is nobody's
    ops: (p, me) => [write(p, p.subtask, me)],
  },
  'write in the description of a task that is nobody’s': {
    by: [...managers, 'guest'],
    ops: (p, me) => [write(p, p.loose, me)],
  },
  'write in the description of a task in the bin': {
    ...{ by: nobody, otherwise: gone, ops: (p, me) => [write(p, p.binnedOfMember, me)] },
  },
  'write in a description in the name of somebody else': {
    by: nobody,
    ops: (p, me) => [write(p, p.task, somebodyElse(me))],
  },
  'comment': { by: all, ops: (p, me) => [comment(p, p.task, me)] },
  'comment on a task in the bin': {
    ...{ by: nobody, otherwise: gone, ops: (p, me) => [comment(p, p.binned, me)] },
  },
  'comment in the name of somebody else': {
    by: nobody,
    ops: (p, me) => [comment(p, p.task, somebodyElse(me))],
  },
  'edit the comment of the guest': {
    by: ['guest'],
    ops: (p) => [{ op: 'PATCH', table: 'comments', id: p.comment, data: { body: 'New' } }],
  },
  'delete the comment of the guest': {
    by: [...managers, 'guest'],
    ops: (p) => [{ op: 'DELETE', table: 'comments', id: p.comment }],
  },
  'attach a file': { by: all, ops: (p, me) => [attach(p, p.task, me)] },
  'attach a file to a task in the bin': {
    ...{ by: nobody, otherwise: gone, ops: (p, me) => [attach(p, p.binned, me)] },
  },
  'attach a file in the name of somebody else': {
    by: nobody,
    ops: (p, me) => [attach(p, p.task, somebodyElse(me))],
  },
  'remove the file of the guest': {
    by: [...managers, 'guest'],
    // Nobody hears whether there is a file they cannot see.
    ops: (p) => [{ op: 'PATCH', table: 'attachments', id: p.file, data: {} }, detach(p.file)],
  },
}

describe('writing through the write API: tasks, comments, descriptions and files', () => {
  /** What the API answers. Everything is undone, so all tests can use the same project. */
  async function answer(who: Who, ops: WriteOp[]) {
    let result: WriteResult | undefined
    const undo = new Error('undo')
    const run = sql.begin(async (tx) => {
      const inside = { begin: (fn: (sp: TransactionSql) => Promise<unknown>) => tx.savepoint(fn) }
      result = await applyTransaction(inside as unknown as Sql, people[who].id, {
        ...{ clientTxId: randomUUID(), ops },
      })
      throw undo
    })
    await expect(run).rejects.toBe(undo)
    return result!.applied ? 'applied' : result!.code
  }
  const onProject = (who: Who) => all.includes(who)

  describe.each(Object.entries(apiCells))('%s', (_, { by, otherwise, ops }) => {
    it.each(everybody)('%s', async (who) => {
      const refusal = onProject(who) ? (otherwise?.[who] ?? 'forbidden') : 'not_found'
      expect(await answer(who, ops(open, people[who]))).toBe(by.includes(who) ? 'applied' : refusal)
    })

    it('in an archived project', async () => {
      for (const who of everybody) {
        const refusal = onProject(who) ? 'project_archived' : 'not_found'
        expect(await answer(who, ops(archived, people[who])), who).toBe(refusal)
      }
    })
  })
})

describe('creating a project', () => {
  const create = async (tx: TransactionSql, me: Person, creator = me.membershipId, org = orgId) => {
    const id = randomUUID()
    await tx`insert into projects ${tx({
      ...{ id, org_id: org, name: 'New', key: 'NEW', colour: 'blue' },
      created_by_membership_id: creator,
    })}`
    return id
  }

  it.each(['admin', 'colleague'] as const)('%s, with everything in one transaction', async (who) => {
    const me = people[who]
    const result = await attempt(me.id, async (tx) => {
      const id = await create(tx, me)
      const below = (values: Record<string, string>) => tx({ org_id: orgId, project_id: id, ...values })
      const [status, manager] = [randomUUID(), { membership_id: me.membershipId, role: 'manager' }]
      await tx`insert into project_members ${below({ id: randomUUID(), ...manager })}`
      await tx`insert into project_members ${below({
        ...{ id: randomUUID(), membership_id: people.guest.membershipId, role: 'member' },
      })}`
      await tx`insert into project_statuses ${below({
        ...{ id: status, name: 'To do', category: 'not_started', colour: 'grey', position: 'V' },
      })}`
      await tx`insert into tasks ${below({
        ...{ id: randomUUID(), title: 'First', status_id: status, position: 'V' },
        created_by_membership_id: me.membershipId,
      })}`
      return tx`select id from projects where id = ${id}`
    })
    expect(result).toBe(1)
  })

  it('is not for people without the permission, or guests who have it', async () => {
    const { hr, unpermitted, member, guest, guestManager, deactivated, outsider } = people
    for (const me of [hr, unpermitted, member, guest, guestManager, deactivated, outsider]) {
      const result = await attempt(me.id, async (tx) => {
        await create(tx, me)
        return { count: 1 }
      })
      expect(result, me.email).toBe(DENIED)
    }
  })

  it('only in their own name and company', async () => {
    const { admin, colleague, outsider } = people
    for (const [me, creator] of [[admin, colleague], [colleague, admin], [outsider, admin]] as const) {
      const run = async (tx: TransactionSql) => {
        await create(tx, me, creator.membershipId)
        return { count: 1 }
      }
      expect(await attempt(me.id, run)).toBe(DENIED)
    }
  })

  it('gives its creator nothing once somebody is on it', async () => {
    const project = await addProject(orgId, people.colleague, [[people.manager, 'manager']])
    expect(await as(people.colleague.id, (tx) => tx`select id from tasks where project_id = ${project.id}`)).toHaveLength(0)
    const result = await attempt(people.colleague.id, (tx) => tx`update projects set name = 'Mine' where id = ${project.id}`)
    expect(result).toBe(0)
  })

  it('a manager who becomes a guest can no longer manage it', async () => {
    const person = await addMember(orgId, 'member')
    await allow(person)
    const project = await addProject(orgId, person, [[person, 'manager']])
    const rename = (tx: TransactionSql) =>
      tx`update projects set name = 'New' where id = ${project.id}`
    expect(await attempt(person.id, rename)).toBe(1)
    await sql`update memberships set role = 'guest' where id = ${person.membershipId}`
    expect(await attempt(person.id, rename)).toBe(0)
  })
})

describe('an admin of one company who is a guest in another', () => {
  let person: Person
  let theirs: TestProject // of the company they are admin of
  let visited: TestProject // where they are a guest
  let hidden: TestProject // in the same company, without them

  beforeAll(async () => {
    const user = await createUser(uniqueEmail('both'))
    const company = await createOrg(user.id)
    person = { ...user, membershipId: company.membershipId }
    const colleague = await addMember(company.orgId, 'member')
    theirs = await addProject(company.orgId, colleague, [[colleague]])
    const membershipId = randomUUID()
    await sql`insert into memberships (id, org_id, user_id, role, can_manage_projects)
      values (${membershipId}, ${orgId}, ${user.id}, 'guest', true)`
    const { member } = people
    visited = await addProject(orgId, member, [[{ ...user, membershipId }, 'manager'], [member]])
    hidden = await addProject(orgId, member, [[member]])
  })

  const seen = (table: string) =>
    table === 'notifications'
      ? stored(table, [theirs.id, visited.id], person.id)
      : stored(table, table === 'task_events' ? [theirs.id] : [theirs.id, visited.id])

  it('reads as an admin there and as a guest here', async () => {
    for (const table of PROJECT_TABLES) {
      expect(await readable(person.id, table), table).toEqual(await seen(table))
    }
    expect((await stored('task_events', [visited.id])).length).toBeGreaterThan(0)
  })

  it('receives as an admin there and as a guest here', async () => {
    const device = await deviceOf(person)
    // Of the company they are admin of only when they ask.
    expect(await ids(device, 'tasks')).toEqual(await stored('tasks', [visited.id]))
    expect(await ids(device, 'task_events')).toEqual([])
    for (const { id, task } of [theirs, visited, hidden]) {
      await device.subscribe('project_open', { project_id: id })
      await device.subscribe('task_history', { task_id: task })
    }
    await device.waitForSync()
    for (const table of PROJECT_TABLES) {
      expect(await ids(device, table), table).toEqual(await seen(table))
    }
    expect((await device.received()).filter((r) => r.data.includes(hidden.id))).toEqual([])
  })

  it('changes as an admin there and as a guest here', async () => {
    const rename = (id: string) =>
      attempt(person.id, (tx) => tx`update projects set name = 'New' where id = ${id}`)
    expect(await rename(theirs.id)).toBe(1)
    expect(await rename(visited.id)).toBe(0)
    expect(await rename(hidden.id)).toBe(0)
    const editTask = (id: string) => attempt(person.id, (tx) => edit(tx, id))
    expect(await editTask(theirs.task)).toBe(1)
    expect(await editTask(visited.task)).toBe(DENIED)
    expect(await editTask(hidden.task)).toBe(0)
  })
})
