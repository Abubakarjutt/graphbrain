import { randomUUID } from 'node:crypto'
import type { RejectionCode, WriteOp } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addMember, overlap, testApp, type Person } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { addProject, addProjectMember, insertRow, type TestProject } from './helpers/projects'

/*
 * The write API for tasks and their labels: sections 4 to 6 and 13 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md. Who may do what is checked
 * for everybody in projects.matrix.test.ts; here are the rules, and what is stored.
 */

afterAll(() => sql.end())

const { call } = testApp()
const send = (by: { token: string }, ops: unknown[]) =>
  call(
    ...(['POST', '/sync/transactions', by.token] as const),
    { clientTxId: randomUUID(), ops },
    { 'x-client-schema': '1' },
  )

const patch = (id: string, data: Record<string, unknown>, table = 'tasks'): WriteOp => ({
  ...{ op: 'PATCH', table, id, data },
})
const remove = (id: string, table = 'tasks'): WriteOp => ({ op: 'DELETE', table, id })

const applied = { status: 200, body: { applied: true } }
const rejected = (code: RejectionCode) => ({ status: 200, body: { applied: false, code } })

// People are never changed by a test, unless it makes its own.
let orgId: string
let admin: Person // on no project
let manager: Person
let member: Person
let guest: Person
let stranger: Person // on no project
let removed: Person // was on the project
let deactivated: Person // still is

beforeAll(async () => {
  const founder = await createUser(uniqueEmail('admin'))
  const company = await createOrg(founder.id)
  orgId = company.orgId
  admin = { ...founder, membershipId: company.membershipId }
  manager = await addMember(orgId, 'member')
  await sql`update memberships set can_manage_projects = true where id = ${manager.membershipId}`
  member = await addMember(orgId, 'member')
  guest = await addMember(orgId, 'guest')
  stranger = await addMember(orgId, 'member')
  removed = await addMember(orgId, 'member')
  deactivated = await addMember(orgId, 'member', 'deactivated')
})

// `task` is the member's, with a subtask that is nobody's. The manager made both, and
// commented on the task.
let project: TestProject
beforeEach(async () => {
  project = await addProject(
    ...([orgId, manager] as const),
    [[manager, 'manager'], [member], [guest], [removed], [deactivated]],
    member,
  )
  await sql`delete from project_members
    where project_id = ${project.id} and membership_id = ${removed.membershipId}`
})

const newTask = (by: Person, data: Record<string, unknown> = {}, id: string = randomUUID()): WriteOp => ({
  ...{ op: 'PUT', table: 'tasks', id },
  data: {
    ...{ org_id: orgId, project_id: project.id, title: 'New', status_id: project.todo },
    ...{ position: 'Z', created_by_membership_id: by.membershipId, ...data },
  },
})
const newLink = (task: string, label: string, data: Record<string, unknown> = {}): WriteOp => ({
  ...{ op: 'PUT', table: 'task_labels', id: randomUUID() },
  data: { org_id: orgId, project_id: project.id, task_id: task, label_id: label, ...data },
})
/** A task that is already there. */
const addTask = (by: Person, data: Record<string, unknown> = {}) =>
  insertRow('tasks', { ...newTask(by, data).data, id: randomUUID() })
const addLabel = (projectId = project.id) =>
  insertRow('project_labels', { org_id: orgId, project_id: projectId, name: 'Idea', colour: 'red' })
const addStatus = (name = 'Extra', category = 'in_progress') =>
  insertRow('project_statuses', {
    ...{ org_id: orgId, project_id: project.id, name, category, colour: 'red', position: 'W' },
  })
const assignedTo = (person: Person | null) => ({
  assignee_membership_id: person?.membershipId ?? null,
})
const bin = (id: string) => sql`update tasks set deleted_at = now() where id = ${id}`
const task = async (id: string) =>
  (await sql`select *, due_date::text as due_date from tasks where id = ${id}`)[0]
const links = (id: string) => sql`select id, label_id from task_labels where task_id = ${id}`

describe('creating a task', () => {
  it('stores it with a number, and a subtask below it', async () => {
    const parent = newTask(member, {
      ...{ title: '  Fix it ', priority: 'high', due_date: '2027-01-31', ...assignedTo(member) },
    })
    const child = newTask(member, { parent_id: parent.id, ...assignedTo(guest) })
    expect(await send(member, [parent, child, newLink(parent.id, project.label)])).toEqual(applied)
    expect(await task(parent.id)).toMatchObject({
      ...{ org_id: orgId, project_id: project.id, number: 3, title: 'Fix it', priority: 'high' },
      ...{ due_date: '2027-01-31', position: 'Z', deleted_at: null, ...assignedTo(member) },
      created_by_membership_id: member.membershipId,
    })
    expect(await task(child.id)).toMatchObject({
      ...{ number: 4, parent_id: parent.id, priority: 'none', due_date: null, ...assignedTo(guest) },
    })
    expect(await links(parent.id)).toHaveLength(1)
  })

  it('goes one level deep, for managers too', async () => {
    await sql`update tasks set ${sql(assignedTo(member))} where id = ${project.subtask}`
    for (const by of [member, manager, admin]) {
      const deeper = newTask(by, { parent_id: project.subtask })
      expect(await send(by, [deeper])).toEqual(rejected('invalid'))
    }
  })

  it('needs a parent in the same project that is not in the bin', async () => {
    const other = await addProject(orgId, manager, [[manager, 'manager']])
    for (const parent of [other.task, randomUUID()]) {
      expect(await send(manager, [newTask(manager, { parent_id: parent })])).toEqual(
        rejected('not_found'),
      )
    }
    await bin(project.task)
    for (const by of [manager, member]) {
      expect(await send(by, [newTask(by, { parent_id: project.task })])).toEqual(
        rejected('not_found'),
      )
    }
  })

  it('needs a status of the project', async () => {
    const other = await addProject(orgId, manager, [[manager, 'manager'], [member]])
    for (const status of [other.todo, randomUUID()]) {
      expect(await send(member, [newTask(member, { status_id: status })])).toEqual(
        rejected('not_found'),
      )
    }
  })

  it('cannot be done in the name of somebody else, or with the company of another', async () => {
    expect(await send(manager, [newTask(member)])).toEqual(rejected('forbidden'))
    const mixed = newTask(manager, { org_id: randomUUID() })
    expect(await send(manager, [mixed])).toEqual(rejected('not_found'))
  })

  it('refuses bad details, and fields only the server writes', async () => {
    const bad = [
      ...[{ title: ' ' }, { title: 'x'.repeat(501) }, { title: 'a\0b' }, { title: null }],
      ...[{ priority: 'later' }, { priority: null }, { status_id: null }, { status_id: 'x' }],
      ...[{ due_date: '2027-02-30' }, { due_date: '2027-01-31T10:00:00Z' }, { due_date: '' }],
      ...[{ position: '' }, { position: 'V0' }, { position: 'a-b' }, { position: null }],
      ...[{ position: 'V'.repeat(513) }],
    ]
    for (const data of bad) {
      const label = JSON.stringify(data)
      expect(await send(manager, [newTask(manager, data)]), label).toEqual(rejected('invalid'))
      expect(await send(manager, [patch(project.task, data)]), label).toEqual(rejected('invalid'))
    }
    for (const data of [{ number: 5 }, { completed_at: null }, { description_mentions: '[]' }]) {
      const label = JSON.stringify(data)
      for (const change of [newTask(manager, data), patch(project.task, data)]) {
        expect(await send(manager, [change]), label).toEqual(rejected('unknown_field'))
      }
    }
  })

  it('takes a full row for one that exists as a change', async () => {
    const row = (title: string) =>
      newTask(manager, { title, position: 'V', ...assignedTo(member) }, project.task)
    expect(await send(member, [row('Renamed')])).toEqual(applied)
    expect(await task(project.task)).toMatchObject({ title: 'Renamed', number: 1 })
    expect(await send(guest, [row('By a guest')])).toEqual(rejected('forbidden'))
  })
})

describe('the person who has a task', () => {
  it('changes everything in it but who has it', async () => {
    const change = {
      ...{ title: 'New', status_id: project.done, priority: 'urgent', due_date: '2027-02-01' },
      position: 'a',
    }
    expect(await send(member, [patch(project.task, change)])).toEqual(applied)
    expect(await task(project.task)).toMatchObject({ ...change, completed_at: expect.any(Date) })
    expect(await send(member, [patch(project.task, { due_date: null })])).toEqual(applied)
    expect((await task(project.task))!.due_date).toBeNull()
    for (const to of [guest, null]) {
      expect(await send(member, [patch(project.task, assignedTo(to))])).toEqual(rejected('forbidden'))
    }
  })

  it('has nothing applied when one field is not theirs to change', async () => {
    const both = patch(project.task, { title: 'New', ...assignedTo(guest) })
    expect(await send(member, [both])).toEqual(rejected('forbidden'))
    expect(await task(project.task)).toMatchObject({ title: 'Fix login', ...assignedTo(member) })
    // A value that is there already is no change.
    const same = patch(project.task, { title: 'New', ...assignedTo(member), org_id: orgId })
    expect(await send(member, [same])).toEqual(applied)
  })

  it('edits, gives away and takes back its subtasks', async () => {
    for (const change of [{ title: 'Mine' }, { priority: 'low' }, assignedTo(guest), assignedTo(null)]) {
      expect(await send(member, [patch(project.subtask, change)])).toEqual(applied)
      expect(await task(project.subtask)).toMatchObject(change)
    }
  })

  it('of a subtask changes only that one', async () => {
    await sql`update tasks set ${sql(assignedTo(guest))} where id = ${project.subtask}`
    expect(await send(guest, [patch(project.subtask, { status_id: project.done })])).toEqual(applied)
    expect((await task(project.task))!.completed_at).toBeNull()
    for (const change of [
      patch(project.subtask, assignedTo(member)),
      patch(project.task, { title: 'New' }),
      newTask(guest, { parent_id: project.task }),
    ]) {
      expect(await send(guest, [change])).toEqual(rejected('forbidden'))
    }
  })
})

describe('a task that is nobody’s', () => {
  it('has its text changed by whoever made it, until somebody has it', async () => {
    const id = await addTask(member)
    expect(await send(member, [patch(id, { title: 'Clearer' })])).toEqual(applied)
    expect(await send(guest, [patch(id, { title: 'Other' })])).toEqual(rejected('forbidden'))
    const fields = [{ status_id: project.done }, { priority: 'low' }, { due_date: '2027-01-01' }, { position: 'a' }]
    for (const change of fields) {
      expect(await send(member, [patch(id, change)])).toEqual(rejected('forbidden'))
    }
    expect(await send(manager, [patch(id, assignedTo(guest))])).toEqual(applied)
    expect(await send(member, [patch(id, { title: 'Again' })])).toEqual(rejected('forbidden'))
  })

  it('is picked up, and then changed, in one transaction', async () => {
    const id = await addTask(manager)
    const move = patch(id, { status_id: project.done })
    expect(await send(guest, [move])).toEqual(rejected('forbidden'))
    expect(await send(guest, [patch(id, assignedTo(member))])).toEqual(rejected('forbidden'))
    expect(await send(guest, [patch(id, assignedTo(guest)), move])).toEqual(applied)
    expect(await task(id)).toMatchObject({ status_id: project.done, ...assignedTo(guest) })
    // Nobody hands it back.
    expect(await send(guest, [patch(id, assignedTo(null))])).toEqual(rejected('forbidden'))
  })

  it('goes to one of two people who pick it up at once', async () => {
    const id = await addTask(manager)
    const results = await overlap(orgId, 2, () =>
      Promise.all([member, guest].map((one) => send(one, [patch(id, assignedTo(one))]))),
    )
    expect(results).toContainEqual(applied)
    expect(results).toContainEqual(rejected('forbidden'))
    const winner = results[0]!.body.applied ? member : guest
    expect(await task(id)).toMatchObject(assignedTo(winner))
  })
})

describe('whoever gets a task', () => {
  it('is an active person on the project', async () => {
    const wrong: [Person, RejectionCode][] = [
      [removed, 'not_on_project'],
      [stranger, 'not_on_project'],
      [admin, 'not_on_project'],
      [{ ...stranger, membershipId: randomUUID() }, 'not_on_project'],
      [deactivated, 'deactivated'],
    ]
    for (const [person, code] of wrong) {
      for (const change of [
        newTask(manager, assignedTo(person)),
        patch(project.task, assignedTo(person)),
        patch(project.subtask, assignedTo(person)),
      ]) {
        expect(await send(manager, [change])).toEqual(rejected(code))
      }
      const below = newTask(member, { parent_id: project.task, ...assignedTo(person) })
      expect(await send(member, [below])).toEqual(rejected(code))
    }
    expect(await task(project.task)).toMatchObject(assignedTo(member))
  })

  it('can be an admin only once they are on the project', async () => {
    const id = await addTask(manager)
    const mine = patch(id, assignedTo(admin))
    expect(await send(admin, [mine])).toEqual(rejected('not_on_project'))
    await addProjectMember(orgId, project.id, admin)
    expect(await send(admin, [mine])).toEqual(applied)
  })

  it('is checked again when a finished task is reopened', async () => {
    const leaver = await addMember(orgId, 'member')
    await addProjectMember(orgId, project.id, leaver)
    const finished = { status_id: project.done, ...assignedTo(leaver) }
    const [first, second] = [await addTask(manager, finished), await addTask(manager, finished)]
    await sql`delete from project_members where membership_id = ${leaver.membershipId}`

    // Finished work keeps the name.
    expect(await send(manager, [patch(first, { title: 'Done' })])).toEqual(applied)
    expect(await task(first)).toMatchObject(assignedTo(leaver))
    const reopen = { status_id: project.todo }
    for (const [person, code] of [[removed, 'not_on_project'], [deactivated, 'deactivated']] as const) {
      const change = patch(first, { ...reopen, ...assignedTo(person) })
      expect(await send(manager, [change])).toEqual(rejected(code))
      const apart = [patch(first, reopen), patch(first, assignedTo(person))]
      expect(await send(manager, apart)).toEqual(rejected(code))
    }
    expect(await send(manager, [patch(first, { ...reopen, ...assignedTo(guest) })])).toEqual(applied)
    expect(await task(first)).toMatchObject({ completed_at: null, ...assignedTo(guest) })
    // Named or not, the person who left does not get it back.
    expect(await send(manager, [patch(second, { ...reopen, ...assignedTo(leaver) })])).toEqual(applied)
    expect(await task(second)).toMatchObject({ completed_at: null, ...assignedTo(null) })
  })
})

describe('the bin', () => {
  it('takes a task with its subtasks, at a moment the database chooses', async () => {
    const parent = newTask(member, assignedTo(member))
    const child = newTask(member, { parent_id: parent.id })
    expect(await send(member, [parent, child])).toEqual(applied)
    const before = Date.now()
    expect(await send(member, [remove(parent.id)])).toEqual(applied)
    const at = (await task(parent.id))!.deleted_at as Date
    expect(Math.abs(at.getTime() - before)).toBeLessThan(60_000)
    expect((await task(child.id))!.deleted_at).toEqual(at)

    // As a device writes it that keeps the row.
    const other = await addTask(member)
    expect(await send(member, [patch(other, { deleted_at: '2020-01-01T00:00:00Z' })])).toEqual(applied)
    expect(((await task(other))!.deleted_at as Date).getTime()).toBeGreaterThan(before - 60_000)
  })

  it('takes from members only what they made, have or nobody has, and nobody else added to', async () => {
    const below = { org_id: orgId, project_id: project.id }
    const comment = (id: string, author: Person, data = {}) =>
      insertRow('comments', {
        ...{ ...below, task_id: id, author_membership_id: author.membershipId, body: 'Hi', ...data },
      })
    const file = (id: string, by: Person) => {
      const own = randomUUID()
      return insertRow('attachments', {
        ...{ ...below, id: own, task_id: id, uploader_membership_id: by.membershipId, size: 1 },
        ...{ name: 'a.txt', mime_type: 'text/plain', path: `${orgId}/${project.id}/${id}/${own}` },
      })
    }
    const cases: [string, RejectionCode | null, () => Promise<string>][] = [
      ['made by the manager', 'forbidden', () => addTask(manager, assignedTo(member))],
      ['given to somebody else', 'forbidden', () => addTask(member, assignedTo(guest))],
      ['with a comment of somebody else', 'forbidden', async () => {
        const id = await addTask(member)
        await comment(id, guest)
        return id
      }],
      ['with a file of somebody else', 'forbidden', async () => {
        const id = await addTask(member)
        await file(id, guest)
        return id
      }],
      ['with a subtask of somebody else', 'forbidden', async () => {
        const id = await addTask(member)
        await addTask(manager, { parent_id: id })
        return id
      }],
      ['with only their own additions', null, async () => {
        const id = await addTask(member, assignedTo(member))
        await comment(id, member)
        await file(id, member)
        await addTask(member, { parent_id: id })
        return id
      }],
      ['with a subtask of somebody else in the bin', null, async () => {
        const id = await addTask(member)
        const subtask = await addTask(member, { parent_id: id, ...assignedTo(guest) })
        await comment(subtask, guest)
        await bin(subtask)
        return id
      }],
      ['with a comment that is deleted', null, async () => {
        const id = await addTask(member)
        await comment(id, guest, { body: '', deleted_at: new Date() })
        return id
      }],
    ]
    for (const [name, code, prepare] of cases) {
      const id = await prepare()
      expect(await send(member, [remove(id)]), name).toEqual(code ? rejected(code) : applied)
      expect((await task(id))!.deleted_at === null, name).toBe(code !== null)
      expect(await send(manager, [remove(id)]), name).toEqual(applied)
    }
  })

  it('keeps the first moment when two people delete a task', async () => {
    expect(await send(manager, [remove(project.task)])).toEqual(applied)
    const { deleted_at } = (await task(project.task))!
    expect(await send(admin, [remove(project.task)])).toEqual(applied)
    expect((await task(project.task))!.deleted_at).toEqual(deleted_at)
    expect(await send(manager, [remove(randomUUID())])).toEqual(rejected('not_found'))
  })

  it('refuses changes to what is in it, for managers too', async () => {
    await bin(project.task)
    const label = await addLabel()
    const [link] = await links(project.task)
    for (const by of [member, manager, admin]) {
      for (const change of [
        ...[{ title: 'New' }, { priority: 'low' }, { position: 'a' }, { due_date: '2027-01-01' }].map(
          (data) => patch(project.task, data),
        ),
        patch(project.task, assignedTo(guest)),
        patch(project.subtask, { title: 'New' }),
        newLink(project.task, label),
        remove(link!.id, 'task_labels'),
      ]) {
        expect(await send(by, [change]), JSON.stringify(change)).toEqual(rejected('not_found'))
      }
    }
    const move = [patch(project.task, { status_id: project.done })]
    expect(await send(member, move)).toEqual(rejected('not_found'))
    const mixed = [patch(project.task, { status_id: project.done, title: 'New' })]
    expect(await send(manager, mixed)).toEqual(rejected('not_found'))
  })

  it('gives back a task with the subtasks that went with it, to managers', async () => {
    const earlier = await addTask(manager, { parent_id: project.task })
    expect(await send(manager, [remove(earlier), remove(project.task)])).toEqual(applied)
    const restore = [patch(project.task, { deleted_at: null })]
    for (const by of [member, guest]) expect(await send(by, restore)).toEqual(rejected('forbidden'))
    expect(await send(manager, restore)).toEqual(applied)
    expect((await task(project.task))!.deleted_at).toBeNull()
    expect((await task(project.subtask))!.deleted_at).toBeNull()
    expect((await task(earlier))!.deleted_at).not.toBeNull()
    expect(await send(manager, [patch(earlier, { deleted_at: null })])).toEqual(applied)
    // Already back: nothing left to do.
    expect(await send(admin, restore)).toEqual(applied)
  })

  it('gives back a subtask only after its parent', async () => {
    const earlier = await addTask(manager, { parent_id: project.task })
    expect(await send(manager, [remove(earlier), remove(project.task)])).toEqual(applied)
    const [parent, ...subtasks] = [project.task, project.subtask, earlier].map((id) =>
      patch(id, { deleted_at: null }),
    )
    for (const subtask of subtasks) {
      expect(await send(manager, [subtask])).toEqual(rejected('parent_deleted'))
      expect(await send(manager, [subtask, parent])).toEqual(rejected('parent_deleted'))
    }
    expect(await send(manager, [parent, ...subtasks])).toEqual(applied)
    expect((await task(earlier))!.deleted_at).toBeNull()
  })
})

describe('statuses and labels of tasks', () => {
  it('a status is emptied and deleted in one transaction, with tasks in the bin', async () => {
    const status = await addStatus()
    const inIt = { status_id: status }
    const [live, binned] = [await addTask(manager, inIt), await addTask(manager, inIt)]
    await bin(binned)
    const { deleted_at } = (await task(binned))!
    const move = (id: string) => patch(id, { status_id: project.done })
    const gone = remove(status, 'project_statuses')

    expect(await send(manager, [move(live), gone])).toEqual(rejected('invalid'))
    expect(await task(live)).toMatchObject(inIt)
    expect(await send(manager, [move(live), move(binned), gone])).toEqual(applied)
    for (const id of [live, binned]) {
      expect(await task(id)).toMatchObject({ status_id: project.done, completed_at: expect.any(Date) })
    }
    // Still in the bin, since the same moment.
    expect((await task(binned))!.deleted_at).toEqual(deleted_at)
    expect(await sql`select from project_statuses where id = ${status}`).toHaveLength(0)
  })

  it('a move to a status that was deleted meanwhile is refused', async () => {
    const status = await addStatus()
    expect(await send(manager, [remove(status, 'project_statuses')])).toEqual(applied)
    const other = await addProject(orgId, manager, [[manager, 'manager']])
    for (const id of [status, other.todo]) {
      expect(await send(member, [patch(project.task, { status_id: id })])).toEqual(
        rejected('not_found'),
      )
    }
    expect(await task(project.task)).toMatchObject({ status_id: project.todo })
  })

  it('labels are put on and taken off by those who may edit the task', async () => {
    const label = await addLabel()
    const link = newLink(project.task, label)
    expect(await send(guest, [link])).toEqual(rejected('forbidden'))
    expect(await send(member, [link])).toEqual(applied)
    expect(await send(guest, [remove(link.id, 'task_labels')])).toEqual(rejected('forbidden'))
    // Whoever made a task that is nobody's changes only its text.
    const own = await addTask(guest)
    expect(await send(guest, [newLink(own, label)])).toEqual(rejected('forbidden'))
    expect(await send(member, [remove(link.id, 'task_labels')])).toEqual(applied)
    // Two people take it off while offline: both wanted it gone.
    expect(await send(member, [remove(link.id, 'task_labels')])).toEqual(applied)
    // As the person who has the parent.
    expect(await send(member, [newLink(project.subtask, label)])).toEqual(applied)
  })

  it('a label is on a task once, also when two people add it offline', async () => {
    const label = await addLabel()
    expect(await send(member, [newLink(project.task, label)])).toEqual(applied)
    expect(await send(manager, [newLink(project.task, label)])).toEqual(applied)
    const found = await links(project.task)
    expect(found.filter((link) => link.label_id === label)).toHaveLength(1)
  })

  it('taking off a label that somebody else had added first is not refused', async () => {
    const label = await addLabel()
    const [first, second] = [newLink(project.task, label), newLink(project.task, label)]
    expect(await send(manager, [first])).toEqual(applied)
    const ids = async () => (await links(project.task)).map((link) => link.id)
    const gone = remove(second.id, 'task_labels')
    // In one transaction, and in two.
    expect(await send(member, [second, gone])).toEqual(applied)
    expect(await send(member, [second])).toEqual(applied)
    expect(await send(member, [gone, patch(project.task, { title: 'Kept' })])).toEqual(applied)
    expect(await task(project.task)).toMatchObject({ title: 'Kept' })
    // The server never stored that id, so the label of the first person stays.
    expect(await ids()).toContain(first.id)
    expect(await ids()).not.toContain(second.id)
    // For somebody who cannot see a link, it is the same as gone, and it stays.
    expect(await send(stranger, [remove(first.id, 'task_labels')])).toEqual(applied)
    expect(await ids()).toContain(first.id)
  })

  it('nobody is told about a new status of a task in the bin', async () => {
    const told = async (id: string) =>
      (await sql`select user_id from notifications where task_id = ${id} and type = 'status'`).map(
        (one) => one.user_id,
      )
    const [live, binned] = [
      await addTask(guest, assignedTo(member)),
      await addTask(guest, assignedTo(member)),
    ]
    await bin(binned)
    const move = (id: string) => patch(id, { status_id: project.done })
    expect(await send(manager, [move(live), move(binned)])).toEqual(applied)
    expect((await told(live)).sort()).toEqual([member.id, guest.id].sort())
    expect(await told(binned)).toEqual([])
    // Moved again as it comes back, it is a task like any other.
    const back = patch(binned, { deleted_at: null, status_id: project.todo })
    expect(await send(manager, [back])).toEqual(applied)
    expect(await told(binned)).toHaveLength(2)
  })

  it('a label is of the same project as the task, and stays where it is', async () => {
    const other = await addProject(orgId, manager, [[manager, 'manager']])
    const label = await addLabel()
    for (const wrong of [
      newLink(project.task, other.label),
      newLink(other.task, label),
      newLink(project.task, label, { project_id: other.id }),
      newLink(project.task, label, { org_id: randomUUID() }),
      newLink(project.task, randomUUID()),
      newLink(randomUUID(), label),
    ]) {
      expect(await send(manager, [wrong])).toEqual(rejected('not_found'))
    }
    const link = newLink(project.task, label)
    expect(await send(manager, [link, link])).toEqual(applied)
    const change = patch(link.id, { label_id: project.label }, 'task_labels')
    expect(await send(manager, [change])).toEqual(rejected('invalid'))
    const unknown = patch(link.id, { colour: 'red' }, 'task_labels')
    expect(await send(manager, [unknown])).toEqual(rejected('unknown_field'))
  })
})

describe('a task', () => {
  it('stays with its project, parent, creator and company', async () => {
    const other = await addProject(orgId, manager, [[manager, 'manager']])
    const second = await addTask(manager)
    for (const data of [
      { project_id: other.id },
      { org_id: randomUUID() },
      { parent_id: second },
      { parent_id: null },
      { created_by_membership_id: member.membershipId },
    ]) {
      expect(await send(manager, [patch(project.subtask, data)]), JSON.stringify(data)).toEqual(
        rejected('invalid'),
      )
    }
  })

  it('has its refusals recorded for the company', async () => {
    const by = await addMember(orgId, 'member')
    await addProjectMember(orgId, project.id, by)
    const [link] = await links(project.task)
    for (const change of [
      patch(project.task, { title: 'Mine' }),
      remove(project.task),
      remove(link!.id, 'task_labels'),
    ]) {
      expect(await send(by, [change])).toEqual(rejected('forbidden'))
    }
    const recorded = await sql`select org_id, payload from write_rejections where user_id = ${by.id}`
    expect(recorded.map((one) => one.org_id)).toEqual(Array(3).fill(orgId))
    // With what was typed.
    expect(JSON.stringify(recorded)).toContain('Mine')
  })
})
