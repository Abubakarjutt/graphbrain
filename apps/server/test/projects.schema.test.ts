import { randomUUID } from 'node:crypto'
import type { Role } from '@graphbrain/domain'
import type { Sql, TransactionSql } from 'postgres'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { addMember, type Person } from './helpers/app'
import { withClaims } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { HISTORY_TABLES } from './helpers/projects'

type Db = Sql | TransactionSql

afterAll(() => sql.end())

// Every test gets its own company, so order and leftover rows do not matter.
let orgId: string
let admin: Person
let manager: Person
let ann: Person
let bob: Person
let project: Project

type Project = { id: string; todo: string; doing: string; done: string }

beforeEach(async () => {
  ;({ orgId, admin } = await newOrg())
  manager = await addMember(orgId, 'member')
  await sql`update memberships set can_manage_projects = true where id = ${manager.membershipId}`
  ann = await addMember(orgId, 'member')
  bob = await addMember(orgId, 'member')
  project = await addProject()
  await join(project.id, manager, 'manager')
  await join(project.id, ann)
  await join(project.id, bob)
  await forget()
})

async function newOrg() {
  const user = await createUser(uniqueEmail('admin'))
  const { orgId: id, membershipId } = await createOrg(user.id)
  return { orgId: id, admin: { ...user, membershipId } as Person }
}

/** Runs one change made by this person. */
const by = <T>(person: Person, fn: (tx: TransactionSql) => Promise<T>) => withClaims(person.id, fn)

/** What preparing a test caused is not what it checks. */
async function forget() {
  await sql`delete from notifications where org_id = ${orgId}`
  await sql`delete from task_events where org_id = ${orgId}`
}

async function insert(table: string, values: Record<string, unknown>, db: Db = sql) {
  const id = (values.id as string | undefined) ?? randomUUID()
  await db`insert into ${db(table)} ${db({ org_id: orgId, ...values, id } as Record<string, string>)}`
  return id
}

async function addProject(values: Record<string, unknown> = {}): Promise<Project> {
  const id = await insert('projects', {
    name: 'Website',
    key: 'WEB',
    colour: 'blue',
    created_by_membership_id: admin.membershipId,
    ...values,
  })
  const org = { org_id: (values.org_id as string | undefined) ?? orgId, project_id: id }
  const status = (name: string, category: string, position: string) =>
    insert('project_statuses', { ...org, name, category, colour: 'grey', position })
  return {
    id,
    todo: await status('To do', 'not_started', 'V'),
    doing: await status('In progress', 'in_progress', 'W'),
    done: await status('Done', 'finished', 'X'),
  }
}

const join = (projectId: string, person: Person, role = 'member', db: Db = sql) =>
  insert('project_members', { project_id: projectId, membership_id: person.membershipId, role }, db)

const leave = (person: Person, db: Db = sql) =>
  db`delete from project_members where project_id = ${project.id}
    and membership_id = ${person.membershipId}`

const deactivate = (person: Person, db: Db = sql) =>
  db`update memberships set status = 'deactivated' where id = ${person.membershipId}`

const addTask = (values: Record<string, unknown> = {}, db: Db = sql) =>
  insert(
    'tasks',
    {
      project_id: project.id,
      title: 'Fix login',
      status_id: project.todo,
      position: 'V',
      created_by_membership_id: manager.membershipId,
      ...values,
    },
    db,
  )

const change = (id: string, values: Record<string, unknown>, db: Db = sql, table = 'tasks') =>
  db`update ${db(table)} set ${db(values as Record<string, string>)} where id = ${id}`

const addComment = (taskId: string, author: Person, mentions: string[] = [], db: Db = sql) =>
  insert(
    'comments',
    {
      project_id: project.id,
      task_id: taskId,
      author_membership_id: author.membershipId,
      body: 'Hello',
      mentions: sql.json(mentions),
    },
    db,
  )

const addFile = (taskId: string, values: Record<string, unknown> = {}) => {
  const id = randomUUID()
  return insert('attachments', {
    id,
    project_id: project.id,
    task_id: taskId,
    uploader_membership_id: ann.membershipId,
    name: 'a.txt',
    size: 1,
    mime_type: 'text/plain',
    path: `${orgId}/${project.id}/${taskId}/${id}`,
    ...values,
  })
}

const addLabel = (name: string) =>
  insert('project_labels', { project_id: project.id, name, colour: 'red' })

const get = async (id: string, table = 'tasks') =>
  (await sql`select * from ${sql(table)} where id = ${id}`)[0]!

const rule = { code: 'P0001', message: 'invalid' }
const foreignKey = { code: '23503' }
const checkFailed = { code: '23514' }

/** `<type> <who>` for each notification since the last call, sorted. */
async function told() {
  const names = new Map(
    Object.entries({ admin, manager, ann, bob }).map(([name, person]) => [person.id, name]),
  )
  const rows = await sql`delete from notifications where org_id = ${orgId} returning type, user_id`
  return rows.map((r) => `${r.type} ${names.get(r.user_id as string) ?? 'someone else'}`).sort()
}

/** The history of a task since the last call, oldest first. */
async function history(taskId: string) {
  const rows = await sql`select * from task_events where task_id = ${taskId} order by at`
  await sql`delete from task_events where task_id = ${taskId}`
  return rows.map((r) => [r.field, r.old_value, r.new_value])
}

describe('project keys', () => {
  const keyOf = async (key: string, values = {}) =>
    (await get((await addProject({ key, ...values })).id, 'projects')).key

  it('get a digit when they are taken in the company', async () => {
    expect((await get(project.id, 'projects')).key).toBe('WEB')
    expect(await keyOf('WEB')).toBe('WEB2')
    expect(await keyOf('WEB')).toBe('WEB3')
  })

  it('stay within 6 characters', async () => {
    const keys = []
    for (let i = 0; i < 10; i += 1) keys.push(await keyOf('ABCDEF'))
    expect(keys.slice(0, 3)).toEqual(['ABCDEF', 'ABCDE2', 'ABCDE3'])
    expect(keys.slice(8)).toEqual(['ABCDE9', 'ABCD10'])
  })

  it('are free to use in another company', async () => {
    const other = await newOrg()
    const values = { org_id: other.orgId, created_by_membership_id: other.admin.membershipId }
    expect(await keyOf('WEB', values)).toBe('WEB')
  })

  it('get a digit on a change too, and can be saved unchanged', async () => {
    const second = await addProject({ key: 'APP' })
    await change(second.id, { key: 'WEB' }, sql, 'projects')
    expect((await get(second.id, 'projects')).key).toBe('WEB2')
    await change(second.id, { key: 'WEB2', name: 'App' }, sql, 'projects')
    expect(await get(second.id, 'projects')).toMatchObject({ key: 'WEB2', name: 'App' })
  })

  it('do not collide when projects are created at once', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()]
    await Promise.all(ids.map((id) => addProject({ id, key: 'SAME' })))
    const keys = await Promise.all(ids.map(async (id) => (await get(id, 'projects')).key))
    expect(keys.sort()).toEqual(['SAME', 'SAME2', 'SAME3'])
  })

  it.each(['web', 'W', '1WEB', 'TOOLONG', 'WÉB'])('cannot be %s', async (key) => {
    await expect(addProject({ key })).rejects.toMatchObject(checkFailed)
  })
})

describe('task numbers', () => {
  it('count up per project, whatever the device sends', async () => {
    const numbers = []
    for (const values of [{}, { number: 40 }, { number: 1 }]) {
      numbers.push((await get(await addTask(values))).number)
    }
    expect(numbers).toEqual([1, 2, 3])
    const other = await addProject()
    const first = await addTask({ project_id: other.id, status_id: other.todo })
    expect((await get(first)).number).toBe(1)
  })

  it('never change', async () => {
    const id = await addTask()
    await expect(change(id, { number: 9 })).rejects.toMatchObject(rule)
  })

  it('differ when tasks are added at once', async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => addTask()))
    const numbers = await Promise.all(ids.map(async (id) => (await get(id)).number as number))
    expect(numbers.sort()).toEqual([1, 2, 3, 4, 5])
  })

  it('do not touch the project or its audit log', async () => {
    const before = await get(project.id, 'projects')
    await addTask()
    const after = await get(project.id, 'projects')
    expect(after.next_number).toBe((before.next_number as number) + 1)
    expect(after.updated_at).toEqual(before.updated_at)
    expect(await sql`select from audit_events where entity_id = ${project.id}`).toHaveLength(1)
  })
})

describe('subtasks', () => {
  it('go under a top-level task of the same project only', async () => {
    const parent = await addTask()
    const child = await addTask({ parent_id: parent })
    await expect(addTask({ parent_id: child })).rejects.toMatchObject(rule)

    const other = await addProject()
    const foreign = await addTask({ project_id: other.id, status_id: other.todo })
    await expect(addTask({ parent_id: foreign })).rejects.toMatchObject(foreignKey)

    // Moving an existing task is held to the same rule.
    const loose = await addTask()
    await expect(change(loose, { parent_id: child })).rejects.toMatchObject(rule)
    await expect(change(parent, { parent_id: loose })).rejects.toMatchObject(rule)
    await expect(change(loose, { parent_id: loose })).rejects.toMatchObject(checkFailed)
    await change(loose, { parent_id: parent })
  })

  it('go to the bin and come back with their parent', async () => {
    const parent = await addTask()
    const child = await addTask({ parent_id: parent })
    const other = await addTask()
    await change(parent, { deleted_at: new Date() })
    expect((await get(child)).deleted_at).toEqual((await get(parent)).deleted_at)
    expect((await get(child)).deleted_at).not.toBeNull()
    expect((await get(other)).deleted_at).toBeNull()
    await change(parent, { deleted_at: null })
    expect((await get(child)).deleted_at).toBeNull()
  })

  it('stay in the bin when they were deleted on their own before', async () => {
    const parent = await addTask()
    const child = await addTask({ parent_id: parent })
    await change(child, { deleted_at: new Date(Date.now() - 60_000) })
    expect((await get(parent)).deleted_at).toBeNull()
    await change(parent, { deleted_at: new Date() })
    await change(parent, { deleted_at: null })
    expect((await get(child)).deleted_at).not.toBeNull()
  })
})

describe('a parent in the bin', () => {
  let parent: string
  let child: string
  beforeEach(async () => {
    parent = await addTask()
    child = await addTask({ parent_id: parent })
    await change(parent, { deleted_at: new Date() })
  })

  it('takes no live subtasks', async () => {
    await expect(addTask({ parent_id: parent })).rejects.toMatchObject(rule)
    const loose = await addTask()
    await expect(change(loose, { parent_id: parent })).rejects.toMatchObject(rule)
    await change(parent, { deleted_at: null })
    await change(loose, { parent_id: parent })
  })

  it('keeps its subtasks there until it is restored', async () => {
    await expect(change(child, { deleted_at: null })).rejects.toMatchObject(rule)
    await change(child, { title: 'Still here' })
    await change(parent, { deleted_at: null })
    expect((await get(child)).deleted_at).toBeNull()
  })
})

describe('fixed columns', () => {
  it('keep creators and authors', async () => {
    const task = await addTask()
    const common = { project_id: project.id, task_id: task }
    const comment = await addComment(task, ann)
    const file = await addFile(task)
    const update = await insert('task_updates', {
      ...common,
      author_membership_id: ann.membershipId,
      data: 'AAA=',
    })
    const cases: [string, string, string][] = [
      ['projects', project.id, 'created_by_membership_id'],
      ['tasks', task, 'created_by_membership_id'],
      ['comments', comment, 'author_membership_id'],
      ['attachments', file, 'uploader_membership_id'],
      ['task_updates', update, 'author_membership_id'],
    ]
    for (const [table, id, column] of cases) {
      await expect(
        change(id, { [column]: bob.membershipId }, sql, table),
        table,
      ).rejects.toMatchObject(rule)
    }
  })

  it('keep rows in their project', async () => {
    const other = await addProject()
    const cases: [string, string][] = [
      ['tasks', await addTask()],
      ['project_statuses', project.todo],
      ['comments', await addComment(await addTask(), ann)],
      ['project_labels', await addLabel('Bug')],
    ]
    for (const [table, id] of cases) {
      await expect(
        change(id, { project_id: other.id }, sql, table),
        table,
      ).rejects.toMatchObject(rule)
    }
    const link = await join(other.id, ann)
    await expect(
      change(link, { membership_id: bob.membershipId }, sql, 'project_members'),
    ).rejects.toMatchObject(rule)
  })

  it('refuse rows that mix projects or companies', async () => {
    const other = await addProject()
    await expect(addTask({ status_id: other.todo })).rejects.toMatchObject(foreignKey)
    const label = await insert('project_labels', {
      project_id: other.id,
      name: 'Bug',
      colour: 'red',
    })
    const task = await addTask()
    await expect(
      insert('task_labels', { project_id: project.id, task_id: task, label_id: label }),
    ).rejects.toMatchObject(foreignKey)

    const theirs = await newOrg()
    await expect(
      addTask({ assignee_membership_id: theirs.admin.membershipId }),
    ).rejects.toMatchObject(foreignKey)
    await expect(join(project.id, theirs.admin)).rejects.toMatchObject(foreignKey)
    await expect(addTask({ org_id: theirs.orgId })).rejects.toMatchObject(foreignKey)
  })
})

describe('completed_at', () => {
  it('follows the category of the status', async () => {
    const id = await addTask({ completed_at: new Date() })
    expect((await get(id)).completed_at).toBeNull()
    await change(id, { status_id: project.done })
    const { completed_at: finished } = await get(id)
    expect(finished).toBeInstanceOf(Date)

    // Neither a device nor a second finished status moves the moment.
    const shipped = await insert('project_statuses', {
      project_id: project.id,
      ...{ name: 'Shipped', category: 'finished', colour: 'grey', position: 'Y' },
    })
    await change(id, { status_id: shipped, completed_at: new Date(0) })
    expect((await get(id)).completed_at).toEqual(finished)

    await change(id, { status_id: project.doing })
    expect((await get(id)).completed_at).toBeNull()
    expect((await get(await addTask({ status_id: project.done }))).completed_at).not.toBeNull()
  })

  it('changes when the status gets another category', async () => {
    const id = await addTask({ status_id: project.doing })
    await change(project.doing, { category: 'finished' }, sql, 'project_statuses')
    expect((await get(id)).completed_at).not.toBeNull()
    await change(project.doing, { category: 'in_progress' }, sql, 'project_statuses')
    expect((await get(id)).completed_at).toBeNull()
  })
})

describe('task history', () => {
  it('has each changed field with who changed it', async () => {
    const id = await addTask()
    expect(await history(id)).toEqual([])
    await by(ann, (tx) => change(id, { title: 'Fix sign-in' }, tx))
    const [event] = await sql`select * from task_events where task_id = ${id}`
    expect(event).toMatchObject({
      org_id: orgId,
      project_id: project.id,
      actor_membership_id: ann.membershipId,
      synced: true,
    })
    expect(await history(id)).toEqual([['title', 'Fix login', 'Fix sign-in']])

    await change(id, { status_id: project.doing })
    expect(await history(id)).toEqual([['status', 'To do', 'In progress']])
    await change(id, { priority: 'high' })
    expect(await history(id)).toEqual([['priority', 'none', 'high']])
    await change(id, { due_date: '2027-01-31' })
    expect(await history(id)).toEqual([['due_date', null, '2027-01-31']])

    const [person] = await sql`select full_name from memberships where id = ${ann.membershipId}`
    await change(id, { assignee_membership_id: ann.membershipId })
    expect(await history(id)).toEqual([['assignee', null, person!.full_name]])

    const label = await addLabel('Bug')
    const link = await insert('task_labels', {
      project_id: project.id,
      task_id: id,
      label_id: label,
    })
    await sql`delete from task_labels where id = ${link}`
    expect(await history(id)).toEqual([
      ['labels', null, 'Bug'],
      ['labels', 'Bug', null],
    ])

    await change(id, { deleted_at: new Date() })
    await change(id, { deleted_at: null })
    expect(await history(id)).toEqual([
      ['deleted', 'false', 'true'],
      ['deleted', 'true', 'false'],
    ])

    await change(id, { position: 'W', title: 'Fix sign-in' })
    expect(await history(id)).toEqual([])
  })

  it('has one description event per person and hour', async () => {
    const id = await addTask()
    const write = (person: Person) =>
      by(person, (tx) =>
        insert(
          'task_updates',
          {
            project_id: project.id,
            task_id: id,
            author_membership_id: person.membershipId,
            data: 'AAA=',
          },
          tx,
        ),
      )
    const actors = async () =>
      (
        await sql`select actor_membership_id as who from task_events
          where task_id = ${id} and field = 'description' order by at`
      ).map((r) => r.who)

    await write(ann)
    await write(ann)
    await write(bob)
    expect(await actors()).toEqual([ann.membershipId, bob.membershipId])

    await sql`delete from task_events where task_id = ${id}`
    await insert('task_events', {
      project_id: project.id,
      task_id: id,
      actor_membership_id: ann.membershipId,
      field: 'description',
      at: new Date(Date.now() - 61 * 60_000),
    })
    await write(ann)
    expect(await actors()).toEqual([ann.membershipId, ann.membershipId])
  })

  it('leaves out what the server itself writes to a description', async () => {
    const id = await addTask()
    await insert('task_updates', {
      project_id: project.id,
      task_id: id,
      author_membership_id: ann.membershipId,
      data: 'AAA=',
    })
    expect(await history(id)).toEqual([])
  })

  it('can only be marked as no longer synced', async () => {
    const id = await addTask()
    await change(id, { title: 'New' })
    await sql`update task_events set synced = false where task_id = ${id}`
    await expect(
      sql`update task_events set new_value = 'x' where task_id = ${id}`,
    ).rejects.toMatchObject(rule)
  })
})

describe('leaving', () => {
  let open: string
  let child: string
  let finished: string
  let elsewhere: string
  beforeEach(async () => {
    const mine = { assignee_membership_id: ann.membershipId }
    open = await addTask(mine)
    child = await addTask({ ...mine, parent_id: await addTask() })
    finished = await addTask({ ...mine, status_id: project.done })
    const other = await addProject()
    await join(other.id, ann)
    elsewhere = await addTask({ ...mine, project_id: other.id, status_id: other.todo })
    await forget()
  })
  /** Whether open, child, finished and elsewhere are still Ann's. */
  const kept = () =>
    Promise.all(
      [open, child, finished, elsewhere].map(
        async (id) => (await get(id)).assignee_membership_id === ann.membershipId,
      ),
    )

  it('a project unassigns its unfinished tasks and tells its managers', async () => {
    await by(admin, (tx) => leave(ann, tx))
    expect(await kept()).toEqual([false, false, true, true])
    // One for each task, so that each can be opened.
    expect(await told()).toEqual(['unassigned manager', 'unassigned manager'])
    expect(await history(open)).toMatchObject([['assignee', expect.any(String), null]])
  })

  it('the company unassigns the unfinished tasks of every project', async () => {
    await by(admin, (tx) => deactivate(ann, tx))
    expect(await kept()).toEqual([false, false, true, false])
    // The other project has no manager to tell.
    expect(await told()).toEqual(['unassigned manager', 'unassigned manager'])
  })

  it('unassigns tasks in the bin too, but tells nobody about them', async () => {
    await change(open, { deleted_at: new Date() })
    await forget()
    await by(admin, (tx) => leave(ann, tx))
    expect(await kept()).toEqual([false, false, true, true])
    expect(await told()).toEqual(['unassigned manager'])
  })

  it('tells only managers who hold the permission or are admins', async () => {
    await sql`update project_members set role = 'manager'
      where project_id = ${project.id} and membership_id = ${bob.membershipId}`
    await join(project.id, admin, 'manager')
    await change(child, { deleted_at: new Date() })
    await forget()
    await leave(ann)
    expect(await told()).toEqual(['unassigned admin', 'unassigned manager'])
  })

  it('does not tell a guest who has the manager role and the permission', async () => {
    await sql`update memberships set role = 'guest', can_manage_projects = true
      where id = ${bob.membershipId}`
    await sql`update project_members set role = 'manager'
      where project_id = ${project.id} and membership_id = ${bob.membershipId}`
    await change(child, { deleted_at: new Date() })
    await forget()
    await leave(ann)
    expect(await told()).toEqual(['unassigned manager'])
  })

  it('does not tell the manager who removed them', async () => {
    await by(manager, (tx) => leave(ann, tx))
    expect(await told()).toEqual([])
  })
})

describe('reopening a finished task', () => {
  let task: string
  beforeEach(async () => {
    const values = { assignee_membership_id: ann.membershipId, status_id: project.done }
    task = await addTask({ ...values, created_by_membership_id: bob.membershipId })
    await forget()
  })
  const reopen: [string, (db: Db) => Promise<unknown>][] = [
    ['by another status', (db) => change(task, { status_id: project.doing }, db)],
    [
      'by another category of its status',
      (db) => change(project.done, { category: 'in_progress' }, db, 'project_statuses'),
    ],
  ]

  describe.each(reopen)('%s', (_, run) => {
    it.each([
      ['left the project', leave],
      ['was deactivated', deactivate],
    ])('unassigns somebody who %s and tells the managers', async (_how, go) => {
      await go(ann)
      expect((await get(task)).assignee_membership_id).toBe(ann.membershipId)
      await forget()
      await by(admin, run)
      expect(await get(task)).toMatchObject({ assignee_membership_id: null, completed_at: null })
      expect((await told()).filter((t) => !t.startsWith('status'))).toEqual(['unassigned manager'])
      expect((await history(task)).filter(([field]) => field === 'assignee')).toEqual([
        ['assignee', expect.any(String), null],
      ])
    })

    it('keeps somebody who is still there', async () => {
      await by(admin, run)
      expect((await get(task)).assignee_membership_id).toBe(ann.membershipId)
      expect((await told()).filter((t) => !t.startsWith('status'))).toEqual([])
    })

    it('tells nobody about a task in the bin', async () => {
      await leave(ann)
      await change(task, { deleted_at: new Date() })
      await forget()
      await by(admin, run)
      expect((await get(task)).assignee_membership_id).toBeNull()
      expect((await told()).filter((t) => !t.startsWith('status'))).toEqual([])
    })
  })
})

describe('notifications', () => {
  const assigned = () => ({ assignee_membership_id: ann.membershipId })

  it('tell a person about a task they are given', async () => {
    const id = await by(manager, (tx) => addTask(assigned(), tx))
    const [row] = await sql`select * from notifications where org_id = ${orgId}`
    expect(row).toMatchObject({
      type: 'assigned',
      user_id: ann.id,
      project_id: project.id,
      task_id: id,
      comment_id: null,
      actor_membership_id: manager.membershipId,
      read_at: null,
      emailed_at: null,
      synced: true,
    })
    expect(await told()).toEqual(['assigned ann'])
    await by(manager, (tx) => change(id, { assignee_membership_id: bob.membershipId }, tx))
    expect(await told()).toEqual(['assigned bob'])
    await by(manager, (tx) => change(id, { title: 'Other', assignee_membership_id: null }, tx))
    expect(await told()).toEqual([])
  })

  it('tell nobody about their own change', async () => {
    const own = await addProject()
    const id = await by(ann, (tx) =>
      addTask({ ...assigned(), created_by_membership_id: ann.membershipId }, tx),
    )
    const mentions = sql.json([ann.membershipId])
    await by(ann, (tx) => change(id, { status_id: project.doing }, tx))
    await by(ann, (tx) => addComment(id, ann, [ann.membershipId], tx))
    await by(ann, (tx) => change(id, { description_mentions: mentions }, tx))
    await by(ann, (tx) => join(own.id, ann, 'member', tx))
    expect(await told()).toEqual([])
  })

  it('tell the assignee and the creator about a status', async () => {
    const id = await addTask(assigned())
    await forget()
    await by(bob, (tx) => change(id, { status_id: project.doing }, tx))
    expect(await told()).toEqual(['status ann', 'status manager'])
    await by(ann, (tx) => change(id, { status_id: project.done }, tx))
    expect(await told()).toEqual(['status manager'])
    // Given and moved at once: one is enough.
    const next = { status_id: project.todo, assignee_membership_id: bob.membershipId }
    await by(ann, (tx) => change(id, next, tx))
    expect(await told()).toEqual(['assigned bob', 'status manager'])
  })

  it('tell a person who is added to a project', async () => {
    const other = await addProject()
    await by(admin, (tx) => join(other.id, bob, 'member', tx))
    expect(await told()).toEqual(['added bob'])
  })

  it('tell assignee, creator and earlier commenters about a comment, once each', async () => {
    const id = await addTask({ ...assigned(), created_by_membership_id: ann.membershipId })
    await addComment(id, bob)
    await addComment(id, bob)
    await addComment(id, ann)
    await forget()
    const comment = await by(manager, (tx) => addComment(id, manager, [], tx))
    expect(await sql`select from notifications where comment_id = ${comment}`).toHaveLength(2)
    expect(await told()).toEqual(['comment ann', 'comment bob'])
  })

  it('tell a person who is mentioned only about the mention', async () => {
    const id = await addTask(assigned())
    await forget()
    const comment = await by(bob, (tx) =>
      addComment(id, bob, [ann.membershipId, ann.membershipId], tx),
    )
    expect(await told()).toEqual(['comment manager', 'mention ann'])
    // An edit tells those it adds.
    const both = sql.json([ann.membershipId, manager.membershipId])
    await by(bob, (tx) => change(comment, { mentions: both, body: 'Hi' }, tx, 'comments'))
    expect(await told()).toEqual(['mention manager'])
  })

  it('tell those a description newly mentions', async () => {
    const id = await addTask()
    const mention = (...people: Person[]) => {
      const mentions = sql.json(people.map((p) => p.membershipId))
      return by(manager, (tx) => change(id, { description_mentions: mentions }, tx))
    }
    await mention(ann)
    expect(await told()).toEqual(['mention ann'])
    await mention(ann, bob)
    expect(await told()).toEqual(['mention bob'])
    // Nobody is taken out again, or a second time would tell them twice.
    await expect(mention(bob)).rejects.toMatchObject(rule)
    expect(await told()).toEqual([])
  })

  it('reach only people who can see the project', async () => {
    const outsider = await addMember(orgId, 'hr')
    const theirs = await newOrg()
    const former = await addMember(orgId, 'member')
    await join(project.id, former)
    await deactivate(former)
    const id = await addTask(assigned())
    await addComment(id, bob)
    await leave(bob)
    await forget()
    const ids = [outsider, former, bob, admin, theirs.admin].map((p) => p.membershipId)
    await by(manager, (tx) => addComment(id, manager, [...ids, 'nonsense'], tx))
    const others = await sql`select from notifications where user_id = ${theirs.admin.id}`
    expect(others).toHaveLength(0)
    // An admin sees every project. Bob commented before, but has left.
    expect(await told()).toEqual(['comment ann', 'mention admin'])
    const mentions = sql.json([outsider.membershipId])
    await by(manager, (tx) => change(id, { description_mentions: mentions }, tx))
    expect(await told()).toEqual([])
  })
})

describe('a project left without a manager', () => {
  let second: Person // another admin
  beforeEach(async () => {
    second = await addMember(orgId, 'admin')
    await forget()
  })
  const setRole = (person: Person, role: Role, db: Db = sql) =>
    db`update memberships set role = ${role} where id = ${person.membershipId}`

  it('is told to the admins on a deactivation', async () => {
    await by(second, (tx) => deactivate(manager, tx))
    const [row] = await sql`select project_id, task_id from notifications where org_id = ${orgId}`
    expect(row).toEqual({ project_id: project.id, task_id: null })
    expect(await told()).toEqual(['no_manager admin'])
  })

  it('is told to the admins when the permission is lost', async () => {
    const lost = { can_manage_projects: false }
    await by(second, (tx) => change(manager.membershipId, lost, tx, 'memberships'))
    expect(await told()).toEqual(['no_manager admin'])
  })

  it('is told to the admins when an admin becomes a member', async () => {
    await leave(manager)
    await join(project.id, second, 'manager')
    await forget()
    await setRole(second, 'member')
    expect(await told()).toEqual(['no_manager admin'])
  })

  it('is told to the admins when the last manager becomes a guest, who keeps the switch', async () => {
    await by(second, (tx) => setRole(manager, 'guest', tx))
    expect(await told()).toEqual(['no_manager admin'])
    // The guest was no manager any more, so nothing is lost now.
    await by(second, (tx) => deactivate(manager, tx))
    expect(await told()).toEqual([])
  })

  it('is told when the only manager left is a guest with the permission', async () => {
    await sql`update memberships set role = 'guest', can_manage_projects = true
      where id = ${ann.membershipId}`
    await sql`update project_members set role = 'manager'
      where project_id = ${project.id} and membership_id = ${ann.membershipId}`
    await forget()
    await by(second, (tx) => deactivate(manager, tx))
    expect(await told()).toEqual(['no_manager admin'])
  })

  it('is not told while another manager is left', async () => {
    // An admin holds the permission without the switch.
    await join(project.id, second, 'manager')
    await forget()
    await by(second, (tx) => deactivate(manager, tx))
    expect(await told()).toEqual([])
  })

  it('is told when the only manager left lacks the permission', async () => {
    await sql`update project_members set role = 'manager'
      where project_id = ${project.id} and membership_id = ${ann.membershipId}`
    await forget()
    await by(second, (tx) => deactivate(manager, tx))
    expect(await told()).toEqual(['no_manager admin'])
  })
})

describe('project_people', () => {
  async function expectCopies(count: number) {
    const want = await sql`select pm.id as link, pm.project_id, m.id as membership_id,
        to_jsonb(m) - 'id' - 'deactivated_at' as membership
      from project_members pm join memberships m on m.id = pm.membership_id
      where pm.org_id = ${orgId} order by pm.id`
    const got = await sql`select id as link, project_id, membership_id,
        to_jsonb(p) - 'id' - 'project_id' - 'membership_id' as membership
      from project_people p where org_id = ${orgId} order by id`
    expect(want).toHaveLength(count)
    expect([...got]).toEqual([...want])
  }

  it('follows members, memberships and profiles', async () => {
    await expectCopies(3)
    await sql`update memberships set title = 'Designer', role = 'hr', can_manage_projects = true
      where id = ${ann.membershipId}`
    await expectCopies(3)
    await sql`update profiles set full_name = 'Sara Khan' where id = ${ann.id}`
    await expectCopies(3)
    await deactivate(ann)
    await expectCopies(3)
    await leave(bob)
    await expectCopies(2)
  })
})

describe('audit log', () => {
  it('records projects and their members', async () => {
    const id = randomUUID()
    const values = { id, name: 'App', key: 'APP', colour: 'blue' }
    const link = await by(admin, async (tx) => {
      await insert('projects', { ...values, created_by_membership_id: admin.membershipId }, tx)
      return join(id, ann, 'member', tx)
    })
    await by(admin, (tx) => change(link, { role: 'manager' }, tx, 'project_members'))
    await by(admin, (tx) => change(id, { archived_at: new Date() }, tx, 'projects'))
    await by(admin, (tx) => tx`delete from project_members where id = ${link}`)
    const events = await sql`select entity, action, actor_id, before, after from audit_events
      where entity_id in (${id}, ${link}) order by at`
    expect(events.map((e) => `${e.entity} ${e.action}`)).toEqual([
      'projects insert',
      'project_members insert',
      'project_members update',
      'projects update',
      'project_members delete',
    ])
    for (const event of events) {
      expect(event.actor_id).toBe(admin.id)
      expect(JSON.stringify([event.before, event.after])).not.toContain('next_number')
    }
  })
})

describe('removing for good', () => {
  async function fill() {
    const parent = await addTask({ assignee_membership_id: ann.membershipId })
    const task = await addTask({ parent_id: parent, assignee_membership_id: ann.membershipId })
    await by(ann, (tx) => addComment(task, ann, [bob.membershipId], tx))
    const common = { project_id: project.id, task_id: task }
    await insert('task_labels', { ...common, label_id: await addLabel('Bug') })
    await insert('task_updates', {
      ...common,
      author_membership_id: ann.membershipId,
      data: 'AAA=',
    })
    return parent
  }
  /** The tables that still have rows of the project. */
  async function left(tables: string[]) {
    const found: string[] = []
    for (const table of tables) {
      const rows = await sql`select from ${sql(table)} where project_id = ${project.id} limit 1`
      if (rows.length > 0) found.push(table)
    }
    return found
  }
  const ofTasks = ['tasks', 'task_labels', 'task_updates', 'comments', 'task_events']

  it('a task takes its subtasks and everything in them along', async () => {
    const parent = await fill()
    expect(await left(ofTasks)).toEqual(ofTasks)
    await sql`delete from tasks where id = ${parent}`
    expect(await left([...ofTasks, 'notifications'])).toEqual([])
  })

  it('a project takes everything along and tells nobody', async () => {
    await fill()
    await by(admin, (tx) => tx`delete from projects where id = ${project.id}`)
    const own = ['project_members', 'project_people', 'project_statuses', 'project_labels']
    expect(await left([...ofTasks, ...own])).toEqual([])
    expect(await told()).toEqual([])
  })

  it('a status in use is refused, and a label leaves its tasks', async () => {
    await fill()
    await expect(
      sql`delete from project_statuses where id = ${project.todo}`,
    ).rejects.toMatchObject(foreignKey)
    await sql`delete from project_labels where project_id = ${project.id}`
    expect(await left(['task_labels'])).toEqual([])
  })
})

describe('new tables', () => {
  const tables = [
    ...['projects', 'project_members', 'project_statuses', 'project_labels', 'tasks'],
    ...['task_labels', 'task_updates', 'comments', 'attachments', 'task_events'],
    ...['notifications', 'project_people'],
  ]

  it('have row-level security, a company and both timestamps', async () => {
    const rows = await sql`select c.relname as name, c.relrowsecurity as rls,
        (select count(*)::int from pg_attribute a where a.attrelid = c.oid
          and a.attname in ('id', 'org_id', 'created_at', 'updated_at')) as columns
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any(${tables})`
    expect(rows).toHaveLength(tables.length)
    for (const row of rows) expect(row).toEqual({ name: row.name, rls: true, columns: 4 })
  })

  it('cannot be truncated by an API role, and anon has no access', async () => {
    const rows = await sql`select t, r, p from unnest(${tables}::text[]) t,
      unnest(array['anon', 'authenticated', 'service_role']) r,
      unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p
      where has_table_privilege(r, 'public.' || t, p) and (p = 'truncate' or r = 'anon')`
    expect([...rows]).toEqual([])
  })

  it('with deleted text are closed to every API role', async () => {
    const rows = await sql`select t, r, p from unnest(${HISTORY_TABLES}::text[]) t,
      unnest(array['anon', 'authenticated', 'service_role', 'powersync_role']) r,
      unnest(array['select', 'insert', 'update', 'delete', 'truncate']) p
      where has_table_privilege(r, 'public.' || t, p)`
    expect([...rows]).toEqual([])
    const open = await sql`select relname from pg_class
      where relname = any (${HISTORY_TABLES}) and not relrowsecurity`
    expect([...open]).toEqual([])
  })

  it('order positions by character code', async () => {
    for (const position of ['b', 'B', 'a', '1']) await addTask({ position })
    const rows = await sql`select position from tasks where project_id = ${project.id}
      order by position`
    expect(rows.map((r) => r.position)).toEqual(['1', 'B', 'a', 'b'])
    for (const position of ['', 'a0', 'a b', 'é', 'a'.repeat(513)]) {
      await expect(addTask({ position }), position).rejects.toMatchObject(checkFailed)
    }
  })

  it('refuse unknown priorities, categories and roles, and files over 50 MB', async () => {
    await expect(addTask({ priority: 'huge' })).rejects.toMatchObject(checkFailed)
    await expect(addTask({ title: ' \n' })).rejects.toMatchObject(checkFailed)
    await expect(
      change(project.todo, { category: 'later' }, sql, 'project_statuses'),
    ).rejects.toMatchObject(checkFailed)
    await expect(join(project.id, admin, 'owner')).rejects.toMatchObject(checkFailed)
    const task = await addTask()
    await addFile(task, { size: 50 * 1024 * 1024 })
    await expect(addFile(task, { size: 50 * 1024 * 1024 + 1 })).rejects.toMatchObject(checkFailed)
  })

  it('keep a file under its own company, project, task and id', async () => {
    const [task, other] = [await addTask(), await addTask()]
    const id = randomUUID()
    const wrong = [
      `${orgId}/${project.id}/${task}/${randomUUID()}`,
      `${orgId}/${project.id}/${other}/${id}`,
      `${orgId}/${randomUUID()}/${task}/${id}`,
      `${randomUUID()}/${project.id}/${task}/${id}`,
      `${orgId}/${project.id}/${task}/${id}/more`,
      id,
    ]
    for (const path of wrong) {
      await expect(addFile(task, { id, path }), path).rejects.toMatchObject(checkFailed)
    }
    await addFile(task)
  })

  it('limit a description update to 256 KiB, but not what the server merges', async () => {
    const task = await addTask()
    const write = (bytes: number, db: Db) =>
      insert(
        'task_updates',
        {
          project_id: project.id,
          task_id: task,
          author_membership_id: ann.membershipId,
          data: Buffer.alloc(bytes).toString('base64'),
        },
        db,
      )
    const limit = 256 * 1024
    await by(ann, (tx) => write(limit, tx))
    // Base64 comes in groups of three bytes, so one byte more can look the same.
    await expect(by(ann, (tx) => write(limit + 3, tx))).rejects.toMatchObject(rule)
    await write(limit * 4, sql)
  })

  it('limit mentions to about 1,000 people', async () => {
    const task = await addTask()
    const ids = (count: number) => Array.from({ length: count }, () => randomUUID())
    const describing = (mentions: unknown[]) =>
      change(task, { description_mentions: sql.json(mentions as string[]) })
    await addComment(task, ann, ids(1000))
    for (const wrong of [ids(1001), ['x'.repeat(50_000)]]) {
      await expect(addComment(task, ann, wrong)).rejects.toMatchObject(checkFailed)
      await expect(describing(wrong)).rejects.toMatchObject(checkFailed)
    }
    await describing(ids(1000))
  })
})
