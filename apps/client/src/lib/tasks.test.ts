import { describe, expect, it } from 'vitest'
import type { Actor } from '@graphbrain/domain'
import { dueWords, endOfWeek, todayIn } from './days'
import {
  arrange,
  byUrgency,
  columnsOf,
  dueGroup,
  matches,
  NO_FILTERS,
  rightsTo,
  shownIn,
  slotAt,
  taskName,
  whyNot,
  type Filters,
  type Task,
} from './tasks'

const task = (id: string, more: Partial<Task> = {}): Task => ({
  ...{ id, projectId: 'web', parentId: null, number: 1, title: `Task ${id}`, statusId: 'todo', priority: 'none' },
  ...{ dueDate: null, assigneeId: null, createdById: 'boss', position: 'V', createdAt: '2026-12-01T09:00:00Z' },
  ...{ talk: 0, files: 0, labels: '[]' },
  ...more,
})
const ids = (tasks: readonly Task[]) => tasks.map(({ id }) => id)
const statuses = [
  { id: 'todo', name: 'To do', category: 'not_started', colour: 'stone', position: 'V' },
  { id: 'done', name: 'Done', category: 'finished', colour: 'sage', position: 'W' },
] as const
const TODAY = '2027-01-12' // a Tuesday

describe('days', () => {
  it('is another day in another time zone', () => {
    const now = Date.parse('2027-01-12T23:30:00Z')
    expect([todayIn('Asia/Karachi', now), todayIn('America/New_York', now), todayIn('UTC', now)]).toEqual([
      '2027-01-13',
      '2027-01-12',
      '2027-01-12',
    ])
  })
  it('falls back to this device when a time zone is not known here', () => {
    expect(todayIn('Mars/Base', Date.parse('2027-01-12T12:00:00Z'))).toMatch(/^2027-01-1[23]$/)
    expect(todayIn(null, Date.parse('2027-01-12T12:00:00Z'))).toMatch(/^2027-01-1[23]$/)
  })
  it('ends a week on Sunday', () => {
    expect([endOfWeek(TODAY), endOfWeek('2027-01-17'), endOfWeek('2027-01-18')]).toEqual([
      '2027-01-17',
      '2027-01-17',
      '2027-01-24',
    ])
  })
  it('says when something is due', () => {
    expect(dueWords('2027-01-12', TODAY)).toEqual({ text: 'Today', daysLate: 0 })
    expect(dueWords('2027-01-13', TODAY)).toEqual({ text: 'Tomorrow', daysLate: -1 })
    expect(dueWords('2027-01-08', TODAY)).toEqual({ text: 'Jan 8', daysLate: 4 })
    expect(dueWords('2026-12-31', TODAY)).toEqual({ text: 'Dec 31, 2026', daysLate: 12 })
  })
})

describe('the tasks of a project', () => {
  it('has them by position, and by id where two devices made the same one', () => {
    const { top } = arrange([task('c', { position: 'W' }), task('b'), task('a'), task('d', { position: 'a' })])
    expect(ids(top)).toEqual(['a', 'b', 'c', 'd'])
  })
  it('keeps subtasks with their task, the ones without a number last', () => {
    const { top, subtasks } = arrange([
      task('p'),
      task('s3', { parentId: 'p', number: null, position: 'A' }),
      task('s2', { parentId: 'p', number: 9 }),
      task('s1', { parentId: 'p', number: 4, position: 'Z' }),
      task('lost', { parentId: 'gone' }),
    ])
    expect(ids(top)).toEqual(['lost', 'p'])
    expect(ids(subtasks.get('p')!)).toEqual(['s1', 's2', 's3'])
  })
  it('puts each in the column of its status, and one with a status that is gone in the first', () => {
    const { top } = arrange([task('a', { statusId: 'done' }), task('b'), task('c', { statusId: 'gone' })])
    expect(columnsOf(statuses, top).map((column) => ids(column.tasks))).toEqual([['b', 'c'], ['a']])
  })
  it('shows a move before it is stored', () => {
    const { top } = arrange([task('a'), task('b'), task('c', { statusId: 'done' })])
    const move = (statusId: string, before: string | null, after: string | null) =>
      columnsOf(statuses, top, { id: 'a', statusId, before, after }).map((column) => ids(column.tasks))
    expect(move('done', 'c', null)).toEqual([['b'], ['c', 'a']])
    expect(move('done', null, 'c')).toEqual([['b'], ['a', 'c']])
    expect(move('todo', 'b', null)).toEqual([['b', 'a'], ['c']])
    expect(move('done', null, null)).toEqual([['b'], ['c', 'a']])
  })
  it('names one that has no number yet', () => {
    expect([taskName(task('a', { number: 12 }), 'WEB'), taskName(task('a', { number: null }), 'WEB')]).toEqual(['WEB-12', 'New task'])
  })
})

describe('filters', () => {
  const filters = (more: Partial<Filters>): Filters => ({ ...NO_FILTERS, ...more })
  const on = (one: Task, more: Partial<Filters>) => matches(one, filters(more), { today: TODAY, finished: one.statusId === 'done' })
  it('takes any choice of one kind, and needs every kind', () => {
    const one = task('a', { assigneeId: 'bob', priority: 'high', labels: '["bug","ui"]' })
    expect(on(one, {})).toBe(true)
    expect(on(one, { who: new Set(['bob', 'mia']) })).toBe(true)
    expect(on(one, { who: new Set(['bob']), priority: new Set(['low']) })).toBe(false)
    expect(on(one, { label: new Set(['ui']) })).toBe(true)
    expect(on(one, { status: new Set(['done']) })).toBe(false)
  })
  it('finds those without an assignee', () => {
    expect(on(task('a'), { who: new Set(['']) })).toBe(true)
    expect(on(task('a', { assigneeId: 'bob' }), { who: new Set(['']) })).toBe(false)
  })
  it('knows due dates: finished tasks are never overdue', () => {
    const late = { due: new Set(['late' as const]) }
    expect(on(task('a', { dueDate: '2027-01-11' }), late)).toBe(true)
    expect(on(task('a', { dueDate: '2027-01-11', statusId: 'done' }), late)).toBe(false)
    expect(on(task('a', { dueDate: '2027-01-12' }), late)).toBe(false)
    const week = { due: new Set(['week' as const]) }
    expect(['2027-01-11', '2027-01-12', '2027-01-17', '2027-01-18'].map((dueDate) => on(task('a', { dueDate }), week))).toEqual([false, true, true, false])
    expect(on(task('a'), { due: new Set(['none' as const]) })).toBe(true)
  })
  it('keeps a task when only one of its subtasks matches', () => {
    const all = arrange([task('p'), task('s', { parentId: 'p', assigneeId: 'bob' }), task('q')])
    const test = (one: Task) => one.assigneeId === 'bob'
    expect(ids(shownIn(all, test))).toEqual(['p'])
    expect(ids(shownIn(all, null))).toEqual(['p', 'q'])
  })
})

describe('my tasks', () => {
  it('sorts days into groups', () => {
    const days = ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-17', '2027-01-18', null]
    expect(days.map((day) => dueGroup(day, TODAY))).toEqual(['late', 'today', 'week', 'week', 'later', 'none'])
  })
  it('has the soonest first, then the most urgent, then the oldest, with nulls last', () => {
    const all = [
      task('new', { createdAt: null }),
      task('old', { createdAt: '2026-01-01T00:00:00Z' }),
      task('mid', { createdAt: '2026-06-01T00:00:00Z' }),
      task('urgent', { priority: 'urgent' }),
      task('soon', { dueDate: '2027-01-13' }),
      task('sooner', { dueDate: '2027-01-12', createdAt: null }),
    ]
    expect(ids(all.sort(byUrgency))).toEqual(['sooner', 'soon', 'urgent', 'old', 'mid', 'new'])
  })
})

describe('what somebody may do', () => {
  const me: Actor = { orgRole: 'member', canManageProjects: false, projectRole: 'member', membershipId: 'me' }
  const names = (id: string) => ({ bob: 'Bob Ray', me: 'Ann Lee' })[id]
  const why = (one: Task, more: { archived?: boolean; assigning?: boolean } = {}) =>
    whyNot(one, { archived: false, me: 'me', nameOf: names, ...more })

  it('is nothing in an archived project', () => {
    expect(rightsTo(task('a', { assigneeId: 'me' }), undefined, me, false).editAll).toBe(true)
    expect(Object.values(rightsTo(task('a', { assigneeId: 'me' }), undefined, me, true))).not.toContain(true)
    expect(why(task('a'), { archived: true })).toBe('This project is archived. Nothing in it can change.')
  })
  it('includes the subtasks of my tasks', () => {
    const parent = task('p', { assigneeId: 'me' })
    const sub = task('s', { parentId: 'p', assigneeId: 'bob' })
    expect(rightsTo(sub, parent, me, false)).toMatchObject({ editAll: true, assign: true })
  })
  it('says who can', () => {
    expect(why(task('a', { assigneeId: 'bob' }))).toBe('Only Bob Ray or a project manager can change this.')
    expect(why(task('a', { assigneeId: 'x' }))).toBe('Only its assignee or a project manager can change this.')
    expect(why(task('a'))).toBe('Nobody is assigned yet. Pick it up to change it.')
    expect(why(task('a', { assigneeId: 'me' }), { assigning: true })).toBe(
      'Only a project manager can give your task to somebody else.',
    )
  })
})

describe('where a card is dropped', () => {
  const lanes = [
    { id: 'todo', left: 0, right: 100, cards: [{ id: 'a', top: 0, bottom: 40 }, { id: 'b', top: 46, bottom: 86 }] },
    { id: 'done', left: 110, right: 210, cards: [] },
  ]
  it('is before the first card whose middle is lower', () => {
    expect(slotAt(lanes, 'x', 50, 10)).toEqual({ statusId: 'todo', before: null, after: 'a' })
    expect(slotAt(lanes, 'x', 50, 30)).toEqual({ statusId: 'todo', before: 'a', after: 'b' })
    expect(slotAt(lanes, 'x', 50, 500)).toEqual({ statusId: 'todo', before: 'b', after: null })
    expect(slotAt(lanes, 'x', 150, 5)).toEqual({ statusId: 'done', before: null, after: null })
  })
  it('does not count the card itself', () => {
    expect(slotAt(lanes, 'a', 50, 10)).toEqual({ statusId: 'todo', before: null, after: 'b' })
  })
  it('is the nearest column between two and beside them', () => {
    expect(slotAt(lanes, 'x', 104, 5)?.statusId).toBe('todo')
    expect(slotAt(lanes, 'x', 999, 5)?.statusId).toBe('done')
    expect(slotAt([], 'x', 0, 0)).toBeNull()
  })
})
