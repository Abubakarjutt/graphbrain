import { beforeEach, expect, it } from 'vitest'
import { projectDevice, receive, saved, task, type ProjectDevice } from '../../test/projects'
import { addComment, deleteComment, editComment, markRead, mentionedIn } from './comments'

let on: ProjectDevice
beforeEach(async () => {
  on = await projectDevice()
  await receive(on.db, [
    ...[task('t1'), task('gone', { deleted_at: '2026-12-01' })],
    comment('mine', 'me'),
    comment('theirs', 'bob'),
  ])
})
const comment = (id: string, by: string): Parameters<typeof receive>[1][number] => [
  'comments',
  { id, org_id: 'o1', project_id: 'p1', task_id: 't1', author_membership_id: by, body: 'Hello', mentions: '["bob"]' },
]

it('adds a comment', async () => {
  const { id } = saved(await addComment(on.actor, { taskId: 't1', body: 'Hi @Bob', mentions: ['bob', 'bob'] }))
  expect(await on.queue()).toEqual([
    [
      {
        ...{ op: 'PUT', table: 'comments', id },
        data: {
          ...{ org_id: 'o1', project_id: 'p1', task_id: 't1', author_membership_id: 'me' },
          ...{ body: 'Hi @Bob', mentions: '["bob"]' },
        },
      },
    ],
  ])
  await on.refused(addComment(on.actor, { taskId: 't1', body: ' \n' }), /Write something/)
  await on.refused(addComment(on.actor, { taskId: 't1', body: 'a'.repeat(100_001) }), /100,000/)
  await on.refused(addComment(on.actor, { taskId: 'gone', body: 'Hi' }), /deleted/)
})

it('edits only its author’s', async () => {
  saved(await editComment(on.actor, { id: 'mine', body: 'Bye', mentions: [] }))
  expect(await on.queue()).toEqual([
    [{ op: 'PATCH', table: 'comments', id: 'mine', data: { body: 'Bye', mentions: '[]', edited_at: expect.any(String) } }],
  ])
  expect(await editComment(on.actor, { id: 'mine', body: 'Bye' })).toMatchObject({ changed: false })
  await on.refused(editComment(on.actor, { id: 'theirs', body: 'Bye' }), /not allowed/)
})

it('deletes one’s own, or as a manager anybody’s, with its text', async () => {
  saved(await deleteComment(on.actor, { id: 'mine' }))
  expect(await on.queue()).toEqual([
    [{ op: 'PATCH', table: 'comments', id: 'mine', data: { body: '', mentions: '[]', deleted_at: expect.any(String) } }],
  ])
  expect(await deleteComment(on.actor, { id: 'mine' })).toMatchObject({ changed: false })
  await on.refused(editComment(on.actor, { id: 'mine', body: 'Back' }), /deleted/)
  await on.refused(deleteComment(on.actor, { id: 'theirs' }), /not allowed/)
  const manager = await projectDevice({ manages: 1, on: 'manager' })
  await receive(manager.db, [task('t1'), comment('theirs', 'bob')])
  saved(await deleteComment(manager.actor, { id: 'theirs' }))
})

it('reads mentions as a list or as its JSON', () => {
  expect(mentionedIn('["a","b"]')).toEqual(['a', 'b'])
  expect(mentionedIn(['a', 1, 'b'])).toEqual(['a', 'b'])
  for (const other of [null, undefined, '', '{}', 'nonsense', 4]) expect(mentionedIn(other)).toEqual([])
})

it('marks notifications as read once, however many', async () => {
  const note = (id: string, read_at: string | null = null): Parameters<typeof receive>[1][number] => [
    'notifications',
    { id, org_id: 'o1', user_id: 'ann', type: 'comment', read_at },
  ]
  const ids = Array.from({ length: 700 }, (_, n) => `n${n}`)
  await receive(on.db, [...ids.map((id) => note(id)), note('old', '2026-12-01T00:00:00Z')])
  saved(await markRead(on.actor, { ids: [...ids, 'old'] }))
  const all = await on.queue()
  for (const ops of all) expect(ops.length).toBeLessThanOrEqual(500)
  expect(all.flat()).toHaveLength(700)
  expect(all[0]![0]).toEqual({ op: 'PATCH', table: 'notifications', id: expect.any(String), data: { read_at: expect.any(String) } })
  expect(await markRead(on.actor, { ids })).toMatchObject({ changed: false })
})
