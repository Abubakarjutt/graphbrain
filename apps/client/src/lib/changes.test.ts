import { describe, expect, it } from 'vitest'
import { changesOfAll, reasonOf } from './changes'

const NAMES: Record<string, string> = { p1: 'Website', me: 'Ann', bob: 'Bob', doing: 'In progress', bug: 'Bug', t1: 'Fix login' }
const names = (id: string | undefined) => (id ? NAMES[id] : undefined)
const row = (table: string, id: string) =>
  (<Record<string, Record<string, string>>>{
    'project_members pm': { project_id: 'p1', membership_id: 'bob' },
    'comments c1': { task_id: 't1' },
    'task_labels tl': { task_id: 't1', label_id: 'bug' },
  })[`${table} ${id}`]
const known = { mine: ['me'], row, server: () => [] }
type Op = Parameters<typeof changesOfAll>[0][number]
const say = (...ops: Op[]) =>
  changesOfAll(ops, 'k', known).map((change) => [
    names(change.aboutId) ?? change.name,
    change.done(names),
    change.refused(names),
    change.text,
  ])
const put = (table: string, id: string, data: object) => ({ op: 'PUT', table, id, data }) as Op
const patch = (table: string, id: string, data: object) => ({ op: 'PATCH', table, id, data }) as Op
const del = (table: string, id: string, old?: object) => ({ op: 'DELETE', table, id, old }) as Op

describe('project changes in words', () => {
  it.each<[string, Op[], unknown[][]]>([
    ['a new project', [put('projects', 'x', { name: 'App' }), put('project_members', 'y', { role: 'manager' }), put('project_statuses', 'z', { name: 'To do' })], [['App', 'Project created', 'Project not created', 'App']]],
    ['its name', [patch('projects', 'p1', { name: 'Site' })], [['Website', 'Name changed to "Site"', 'Name not changed to "Site"', 'Site']]],
    ['archiving', [patch('projects', 'p1', { archived_at: '2026' })], [['Website', 'Project archived', 'Project not archived', undefined]]],
    ['restoring', [patch('projects', 'p1', { archived_at: null })], [['Website', 'Project restored', 'Project not restored', undefined]]],
    ['a new person', [put('project_members', 'x', { project_id: 'p1', membership_id: 'bob', role: 'member' })], [['Website', 'Bob added', 'Bob not added', undefined]]],
    ['a removed person', [del('project_members', 'gone', { project_id: 'p1', membership_id: 'bob' })], [['Website', 'Bob removed', 'Bob not removed', undefined]]],
    ['a refused removal', [del('project_members', 'pm')], [['Website', 'Bob removed', 'Bob not removed', undefined]]],
    ['a role', [patch('project_members', 'pm', { role: 'manager' })], [['Website', 'Bob made a manager', 'Bob not made a manager', undefined]]],
    ['a new status', [put('project_statuses', 'x', { project_id: 'p1', name: 'Later' })], [['Website', 'Status "Later" added', 'Status "Later" not added', 'Later']]],
    ['a deleted status, without the tasks it moved', [patch('tasks', 't1', { status_id: 'x' }), del('project_statuses', 'doing', { project_id: 'p1', name: 'In progress' })], [['In progress', 'Status deleted', 'Status not deleted', undefined]]],
    ['a label', [patch('project_labels', 'bug', { name: 'Defect' })], [['Bug', 'Name changed to "Defect"', 'Name not changed to "Defect"', 'Defect']]],
    ['a new task', [put('tasks', 'x', { title: 'New', project_id: 'p1' })], [['New', 'Task created in Website', 'Task not created in Website', 'New']]],
    ['a moved task', [patch('tasks', 't1', { status_id: 'doing', position: 'V' })], [['Fix login', 'Status changed to In progress', 'Status not changed to In progress', undefined]]],
    ['a place on the board', [patch('tasks', 't1', { position: 'V' })], [['Fix login', 'Moved', 'Not moved', undefined]]],
    ['picking up', [patch('tasks', 't1', { assignee_membership_id: 'me' })], [['Fix login', 'Assignee changed to Ann', 'Assignee not changed to Ann', undefined]]],
    ['the bin, once with subtasks', [patch('tasks', 't1', { deleted_at: '2026' }), patch('tasks', 't2', { deleted_at: '2026' })], [['Fix login', 'Moved to the bin (2 tasks)', 'Not moved to the bin (2 tasks)', undefined]]],
    ['the bin again', [patch('tasks', 't1', { deleted_at: null })], [['Fix login', 'Restored', 'Not restored', undefined]]],
    ['a comment', [put('comments', 'x', { task_id: 't1', body: 'Hi all' })], [['Fix login', 'Comment added', 'Comment not added', 'Hi all']]],
    ['a changed comment', [patch('comments', 'c1', { body: 'Hello', edited_at: '2026' })], [['Fix login', 'Comment changed', 'Comment not changed', 'Hello']]],
    ['a deleted comment', [patch('comments', 'c1', { body: '', deleted_at: '2026' })], [['Fix login', 'Comment deleted', 'Comment not deleted', undefined]]],
    ['a label taken off', [del('task_labels', 'tl')], [['Fix login', 'Label Bug removed', 'Label Bug not removed', undefined]]],
    ['notifications', [patch('notifications', 'n1', { read_at: '2026' }), patch('notifications', 'n2', { read_at: '2026' })], [['Inbox', 'Marked as read', 'Not marked as read', undefined]]],
    ['a description', [put('task_updates', 'u1', { task_id: 't1', data: '%' }), put('task_updates', 'u2', { task_id: 't1', data: '%' })], [['Fix login', 'Description changed', 'Description not changed', undefined]]],
  ])('%s', (_, ops, expected) => {
    expect(say(...ops)).toEqual(expected)
  })
})

describe('reasons', () => {
  it.each([
    ['invalid', del('project_statuses', 'x'), /gave a task this status/],
    ['forbidden', put('task_updates', 'x', {}), /given to somebody else/],
    ['not_found', patch('tasks', 'x', {}), /deleted, or you are no longer on the project/],
    ['project_archived', patch('tasks', 'x', {}), /archived/],
    ['parent_deleted', patch('tasks', 'x', {}), /in the bin/],
    ['earlier_refused', put('task_updates', 'x', {}), /builds on text that was not accepted/],
    ['not_on_project', patch('tasks', 'x', {}), /not on the project/],
    // As the server says it.
    ['forbidden', patch('memberships', 'x', {}), /^Server words$/],
    ['something_new', patch('tasks', 'x', {}), /^Server words$/],
    [null, patch('tasks', 'x', {}), /^Server words$/],
  ])('%s', (code, op, words) => {
    expect(reasonOf(code, 'Server words', [op])).toMatch(words)
  })

  it('says that the status is gone when the task is still there', () => {
    const moved = [patch('tasks', 't1', { status_id: 'gone' })]
    const here = (...ids: string[]) => new Set(ids)
    expect(reasonOf('not_found', 'x', moved, here('t1'))).toMatch(/status was deleted/)
    expect(reasonOf('not_found', 'x', moved, here('t1', 'gone'))).toMatch(/It was deleted, or/)
    expect(reasonOf('not_found', 'x', moved, here())).toMatch(/It was deleted, or/)
    const made = [put('tasks', 't2', { project_id: 'p1', status_id: 'gone' })]
    expect(reasonOf('not_found', 'x', made, here('p1'))).toMatch(/status was deleted/)
  })
})
