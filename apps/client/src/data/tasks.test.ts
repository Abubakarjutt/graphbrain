import { beforeEach, describe, expect, it } from 'vitest'
import { onServer, projectDevice, receive, saved, task, type ProjectDevice } from '../../test/projects'
import {
  binTask,
  createTask,
  linkId,
  moveTask,
  pickUpTask,
  restoreTask,
  setTaskLabels,
  updateTask,
} from './tasks'

let on: ProjectDevice
beforeEach(async () => {
  on = await projectDevice()
})
const mine = (id: string, more = {}) => task(id, { assignee_membership_id: 'me', ...more })
const patch = (id: string, data: object) => ({ op: 'PATCH', table: 'tasks', id, data })
const column = async (status: string) =>
  (
    await on.db.getAll<{ id: string }>('select id from tasks where status_id = ? order by position, id', [status])
  ).map(({ id }) => id)

describe('createTask', () => {
  it('sends no number, and nothing else that the server sets', async () => {
    await receive(on.db, [task('t1')])
    const { id } = saved(await createTask(on.actor, { projectId: 'p1', title: ' Fix login ' }))
    expect(await on.queue()).toEqual([
      [
        {
          ...{ op: 'PUT', table: 'tasks', id },
          data: {
            ...{ org_id: 'o1', project_id: 'p1', title: 'Fix login', status_id: 'todo', priority: 'none' },
            ...{ position: expect.any(String), created_by_membership_id: 'me' },
          },
        },
      ],
    ])
    expect(await on.db.get('select number from tasks where id = ?', [id])).toEqual({ number: null })
    expect(await column('todo')).toEqual(['t1', id]) // at the end
  })

  it('takes a status, an assignee, a date and a priority', async () => {
    const more = { statusId: 'doing', assigneeId: 'me', dueDate: '2027-01-31', priority: 'high' } as const
    saved(await createTask(on.actor, { projectId: 'p1', title: 'A', ...more }))
    expect((await on.queue())[0]![0]!.data).toMatchObject({
      ...{ status_id: 'doing', assignee_membership_id: 'me', due_date: '2027-01-31', priority: 'high' },
    })
  })

  it('refuses what the server would', async () => {
    await receive(on.db, [task('t1'), mine('t2'), task('t3', { parent_id: 't2' }), mine('t4', { deleted_at: '2026-12-01' })])
    const { actor, refused } = on
    const a = { projectId: 'p1', title: 'A' }
    await refused(createTask(actor, { ...a, title: ' ' }), /Enter a title/)
    await refused(createTask(actor, { ...a, projectId: 'p2' }), /archived/)
    await refused(createTask(actor, { ...a, projectId: 'p3' }), /not on this project/)
    await refused(createTask(actor, { ...a, assigneeId: 'bob' }), /not allowed/)
    await refused(createTask(actor, { ...a, parentId: 't1' }), /not allowed/)
    await refused(createTask(actor, { ...a, parentId: 't4' }), /deleted/)
    await refused(createTask(actor, { ...a, parentId: 't3' }), /subtask/)
    await refused(createTask(actor, { ...a, parentId: 't2', assigneeId: 'eve' }), /not on the project/)
    await refused(createTask(actor, { ...a, statusId: 'nowhere' }), /status/)
    saved(await createTask(actor, { ...a, parentId: 't2', assigneeId: 'bob' }))
  })
})

describe('updateTask', () => {
  it('sends only what is different', async () => {
    await receive(on.db, [mine('t1')])
    saved(await updateTask(on.actor, { id: 't1', title: 'Task t1', priority: 'low', dueDate: null }))
    expect(await on.queue()).toEqual([[patch('t1', { priority: 'low' })]])
    expect(await updateTask(on.actor, { id: 't1', priority: 'low' })).toMatchObject({ changed: false })
  })

  it('picks a task up before it changes it, in two operations', async () => {
    await receive(on.db, [task('t1')])
    saved(await updateTask(on.actor, { id: 't1', assigneeId: 'me', statusId: 'doing', title: 'Mine' }))
    expect(await on.queue()).toEqual([
      [patch('t1', { assignee_membership_id: 'me' }), patch('t1', { title: 'Mine', status_id: 'doing' })],
    ])
  })

  it('changes a subtask and gives it to somebody else at once', async () => {
    await receive(on.db, [mine('t1'), mine('t2', { parent_id: 't1' })])
    saved(await updateTask(on.actor, { id: 't2', assigneeId: 'bob', title: 'For Bob' }))
    expect(await on.queue()).toEqual([
      [patch('t2', { title: 'For Bob', assignee_membership_id: 'bob' })],
    ])
  })

  it('refuses what the server would', async () => {
    await receive(on.db, [
      ...[task('others', { assignee_membership_id: 'bob' }), mine('t1'), mine('gone', { deleted_at: '2026-12-01' })],
      task('own', { created_by_membership_id: 'me' }),
    ])
    const { actor, refused } = on
    await refused(updateTask(actor, { id: 'others', title: 'A' }), /not allowed/)
    await refused(updateTask(actor, { id: 't1', assigneeId: null }), /not allowed/)
    await refused(updateTask(actor, { id: 't1', assigneeId: 'bob' }), /not allowed/)
    await refused(updateTask(actor, { id: 'gone', title: 'A' }), /deleted/)
    await refused(updateTask(actor, { id: 'nothing', title: 'A' }), /no longer/)
    await refused(updateTask(actor, { id: 't1', dueDate: '2027-02-30' }), /date/)
    await refused(updateTask(actor, { id: 'own', priority: 'low' }), /not allowed/)
    saved(await updateTask(actor, { id: 'own', title: 'Renamed' }))
  })
})

it('pickUpTask takes one that nobody has', async () => {
  await receive(on.db, [task('t1'), task('t2', { assignee_membership_id: 'bob' })])
  saved(await pickUpTask(on.actor, { id: 't1' }))
  expect(await on.queue()).toEqual([[patch('t1', { assignee_membership_id: 'me' })]])
  expect(await pickUpTask(on.actor, { id: 't1' })).toMatchObject({ changed: false })
  await on.refused(pickUpTask(on.actor, { id: 't2' }), /Somebody else/)
  const admin = await projectDevice({ role: 'admin', on: null })
  await receive(admin.db, [task('t1')])
  await admin.refused(pickUpTask(admin.actor, { id: 't1' }), /not on the project/)
})

describe('moveTask', () => {
  beforeEach(() => receive(on.db, [mine('a', { position: 'A' }), mine('b', { position: 'B' }), mine('c', { position: 'C' })]))

  it('puts it between two others, first, or last', async () => {
    saved(await moveTask(on.actor, { id: 'c', statusId: 'todo', before: 'a', after: 'b' }))
    expect(await column('todo')).toEqual(['a', 'c', 'b'])
    saved(await moveTask(on.actor, { id: 'b', statusId: 'todo', before: null, after: 'a' }))
    expect(await column('todo')).toEqual(['b', 'a', 'c'])
    saved(await moveTask(on.actor, { id: 'b', statusId: 'todo', before: 'c', after: null }))
    expect(await column('todo')).toEqual(['a', 'c', 'b'])
    for (const [op] of await on.queue()) expect(Object.keys(op!.data!)).toEqual(['position'])
  })

  it('to another status is one operation, and last when it names no neighbours', async () => {
    await receive(on.db, [task('d', { status_id: 'doing', position: 'X' })])
    saved(await moveTask(on.actor, { id: 'a', statusId: 'doing', before: null, after: null }))
    expect(await column('doing')).toEqual(['d', 'a'])
    expect(await on.queue()).toEqual([[patch('a', { status_id: 'doing', position: expect.any(String) })]])
  })

  it('writes nothing when it is there already', async () => {
    expect(await moveTask(on.actor, { id: 'b', statusId: 'todo', before: 'a', after: 'c' })).toMatchObject({ changed: false })
  })

  it('goes by where the neighbours are now, and ignores one that left', async () => {
    await onServer(on.db, "update tasks set status_id = 'done' where id = 'b'")
    saved(await moveTask(on.actor, { id: 'a', statusId: 'todo', before: 'b', after: 'c' }))
    expect(await column('todo')).toEqual(['a', 'c'])
    saved(await moveTask(on.actor, { id: 'a', statusId: 'todo', before: 'c', after: 'b' }))
    expect(await column('todo')).toEqual(['c', 'a'])
  })

  it('is stable with two at the same position', async () => {
    await onServer(on.db, "update tasks set position = 'A' where id = 'b'")
    saved(await moveTask(on.actor, { id: 'c', statusId: 'todo', before: 'a', after: 'b' }))
    expect((await column('todo')).sort()).toEqual(['a', 'b', 'c'])
  })
})

describe('the bin', () => {
  const inBin = async () =>
    (await on.db.getAll<{ id: string }>('select id from tasks where deleted_at is not null order by id')).map(({ id }) => id)

  it('takes the subtasks along, and gives back only those', async () => {
    on = await projectDevice({ role: 'admin' })
    await receive(on.db, [
      ...[task('t1'), task('s1', { parent_id: 't1' })],
      task('s2', { parent_id: 't1', deleted_at: '2026-12-01T00:00:00Z' }),
    ])
    saved(await binTask(on.actor, { id: 't1' }))
    expect(await inBin()).toEqual(['s1', 's2', 't1'])
    await on.refused(restoreTask(on.actor, { id: 's1' }), /Restore that one first/)
    saved(await restoreTask(on.actor, { id: 't1' }))
    expect(await inBin()).toEqual(['s2'])
    const [bin, restore] = await on.queue()
    expect(bin!.map(({ id }) => id)).toEqual(['t1', 's1']) // the parent first
    expect(restore).toEqual([patch('t1', { deleted_at: null }), patch('s1', { deleted_at: null })])
    expect(await restoreTask(on.actor, { id: 't1' })).toMatchObject({ changed: false })
  })

  it.each<[string, Parameters<typeof receive>[1]]>([
    ['a comment', [['comments', { id: 'c', task_id: 't1', author_membership_id: 'bob', body: 'Hi' }]]],
    ['a file', [['attachments', { id: 'f', task_id: 't1', uploader_membership_id: 'bob' }]]],
    ['a subtask', [task('s', { parent_id: 't1', created_by_membership_id: 'bob' })]],
    ['a subtask of theirs', [task('s', { parent_id: 't1', created_by_membership_id: 'me', assignee_membership_id: 'bob' })]],
  ])('is not for what somebody else added %s to', async (_, rows) => {
    await receive(on.db, [task('t1', { created_by_membership_id: 'me' }), ...rows])
    await on.refused(binTask(on.actor, { id: 't1' }), /Others have added/)
  })

  it('is for what one made, and restoring is for managers', async () => {
    await receive(on.db, [
      task('t1', { created_by_membership_id: 'me' }),
      ['comments', { id: 'c', task_id: 't1', author_membership_id: 'bob', body: '', deleted_at: '2026-12-01' }],
      task('t2'),
    ])
    saved(await binTask(on.actor, { id: 't1' }))
    await on.refused(binTask(on.actor, { id: 't2' }), /not allowed/)
    await on.refused(restoreTask(on.actor, { id: 't1' }), /not allowed/)
  })
})

describe('setTaskLabels', () => {
  it('gives a link the same id on every device, and changes only what differs', async () => {
    await receive(on.db, [
      mine('t1'),
      ['project_labels', { id: 'idea', org_id: 'o1', project_id: 'p1', name: 'Idea', colour: 'plum' }],
      ['task_labels', { id: 'made-elsewhere', org_id: 'o1', project_id: 'p1', task_id: 't1', label_id: 'bug' }],
    ])
    const id = await linkId('t1', 'idea')
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await linkId('t1', 'idea')).toBe(id)
    expect(await linkId('t1', 'bug')).not.toBe(id)
    saved(await setTaskLabels(on.actor, { id: 't1', labelIds: ['bug', 'idea', 'idea'] }))
    saved(await setTaskLabels(on.actor, { id: 't1', labelIds: [] }))
    const [add, remove] = await on.queue()
    expect(add).toEqual([
      { op: 'PUT', table: 'task_labels', id, data: { org_id: 'o1', project_id: 'p1', task_id: 't1', label_id: 'idea' } },
    ])
    expect(remove!.map((op) => `${op.op} ${op.id}`).sort()).toEqual([`DELETE ${id}`, 'DELETE made-elsewhere'].sort())
    await on.refused(setTaskLabels(on.actor, { id: 't1', labelIds: ['none'] }), /label/)
  })

  it('makes the id of a UUID version 5', async () => {
    // Worked out with Python: uuid.uuid5(NAMESPACE, 'a:b').
    expect(await linkId('a', 'b')).toBe('80d8d7e8-b045-5b52-a291-2f2c6c46a49f')
  })
})
