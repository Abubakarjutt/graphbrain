import type { CommonPowerSyncDatabase } from '@powersync/common'
import { expect } from 'vitest'
import type { Actor, Outcome } from '../src/data/actions'
import type { Role, WriteOp } from '@graphbrain/domain'
import { device } from './db'

type Row = Record<string, string | number | null>

/** As if sync had brought these rows. */
export async function receive(db: CommonPowerSyncDatabase, rows: [table: string, row: Row][]) {
  await db.writeTransaction(async (tx) => {
    const { last } = await tx.get<{ last: number }>('select ifnull(max(id), 0) as last from ps_crud')
    for (const [table, row] of rows) {
      const names = Object.keys(row)
      await tx.execute(
        `insert into ${table} (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`,
        Object.values(row),
      )
    }
    await tx.execute('delete from ps_crud where id > ?', [last])
  })
}
/** The same for changes and removals. */
export async function onServer(db: CommonPowerSyncDatabase, sql: string, values: (string | number | null)[] = []) {
  await db.writeTransaction(async (tx) => {
    const { last } = await tx.get<{ last: number }>('select ifnull(max(id), 0) as last from ps_crud')
    await tx.execute(sql, values)
    await tx.execute('delete from ps_crud where id > ?', [last])
  })
}

const org_id = 'o1'
const P1 = { org_id, project_id: 'p1' }
export const task = (id: string, more: Row = {}): [string, Row] => [
  'tasks',
  {
    ...{ ...P1, id, title: `Task ${id}`, status_id: 'todo', priority: 'none', position: 'V' },
    ...{ created_by_membership_id: 'boss', ...more },
  },
]

/**
 * A device of Ann, `me`, in company o1. In project p1 ("Website") are me, as `on`, Bob, Gus who is a guest,
 * and the manager, boss. Eve is in the company only. It has four statuses, a label and no tasks. Project
 * p2 is archived, and p3 is one that nobody here is on.
 */
export async function projectDevice({
  role = 'member',
  manages = 0,
  on = 'member',
}: { role?: Role; manages?: 0 | 1; on?: 'manager' | 'member' | null } = {}) {
  const db = (await device()).open()
  await db.init()
  const person = (id: string, more: Row = {}): [string, Row] => [
    'memberships',
    { id, org_id, user_id: `u-${id}`, role: 'member', status: 'active', can_manage_projects: 0, ...more },
  ]
  const member = (id: string, as = 'member'): [string, Row] => [
    'project_members',
    { ...P1, id: `pm-${id}`, membership_id: id, role: as },
  ]
  const project = (id: string, name: string, more: Row = {}): [string, Row] => [
    'projects',
    { id, org_id, name, key: name.slice(0, 3).toUpperCase(), colour: 'sky', created_by_membership_id: 'boss', ...more },
  ]
  const status = (id: string, name: string, category: string, position: string): [string, Row] => [
    'project_statuses',
    { ...P1, id, name, category, colour: 'stone', position },
  ]
  await receive(db, [
    ['profiles', { id: 'ann', full_name: 'Ann Lee' }],
    person('me', { user_id: 'ann', role, can_manage_projects: manages }),
    person('boss', { can_manage_projects: 1 }),
    person('bob'),
    person('gus', { role: 'guest' }),
    person('eve'),
    person('left', { status: 'deactivated' }),
    project('p1', 'Website'),
    project('p2', 'Old', { archived_at: '2026-12-01T00:00:00Z' }),
    project('p3', 'Mobile'),
    ...(on ? [member('me', on)] : []),
    member('boss', 'manager'),
    member('bob'),
    member('gus'),
    ['project_members', { org_id, project_id: 'p2', id: 'pm-old', membership_id: 'me', role: on ?? 'member' }],
    status('todo', 'To do', 'not_started', 'V'),
    status('doing', 'In progress', 'in_progress', 'W'),
    status('done', 'Done', 'finished', 'X'),
    ['project_labels', { ...P1, id: 'bug', name: 'Bug', colour: 'brick' }],
  ])
  const actor: Actor = { db, userId: 'ann', orgId: org_id }
  /** What is queued, by transaction. */
  const queue = async (): Promise<WriteOp[][]> => {
    const rows = await db.getAll<{ tx_id: number; data: string }>('select tx_id, data from ps_crud order by id')
    const all = new Map<number, WriteOp[]>()
    for (const { tx_id, data } of rows) {
      const { op, type, id, data: values } = JSON.parse(data)
      all.set(tx_id, [...(all.get(tx_id) ?? []), { op, table: type, id, ...(values ? { data: values } : {}) }])
    }
    return [...all.values()]
  }
  const uploaded = () => db.execute('delete from ps_crud')
  async function refused(outcome: Promise<Outcome>, message: RegExp) {
    const before = await queue()
    expect(await outcome).toMatchObject({ ok: false, message: expect.stringMatching(message) })
    expect(await queue()).toEqual(before)
  }
  return { db, actor, queue, uploaded, refused }
}
export type ProjectDevice = Awaited<ReturnType<typeof projectDevice>>

export function saved(outcome: Outcome) {
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome
}
