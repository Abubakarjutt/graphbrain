import type { ProjectRole, Role } from '@graphbrain/domain'
import { act, screen, waitFor } from '@testing-library/react'
import { expect } from 'vitest'
import { company, setupApp } from './app'

export type Row = [table: string, row: Record<string, string | number | null>]
const org_id = 'o1'
const SYNCED = '2026-12-01T09:00:00.000Z'

export const member = (project_id: string, membership_id: string, role: ProjectRole = 'member'): Row => [
  'project_members',
  { id: `${project_id}-${membership_id}`, org_id, project_id, membership_id, role, created_at: SYNCED },
]
export const project = (id: string, name: string, key: string, more: Row[1] = {}): Row => [
  'projects',
  { id, org_id, name, key, colour: 'amber', created_by_membership_id: 'boss', created_at: SYNCED, ...more },
]
/** Every project has some. Without them it is not on this device. */
export const statuses = (project_id: string): Row[] =>
  (
    [
      ['todo', 'To do', 'not_started', 'V'],
      ['doing', 'In progress', 'in_progress', 'W'],
      ['done', 'Done', 'finished', 'X'],
    ] as const
  ).map(([id, name, category, position]) => [
    'project_statuses',
    { id: `${project_id}-${id}`, org_id, project_id, name, category, colour: 'stone', position, created_at: SYNCED },
  ])
export const task = (id: string, title: string, more: Row[1] = {}): Row => [
  'tasks',
  {
    ...{ id, org_id, project_id: 'web', title, status_id: 'web-todo', priority: 'none', position: 'V' },
    ...{ created_by_membership_id: 'boss', created_at: SYNCED, ...more },
  },
]
const colleague = (id: string, full_name: string, more: Row[1] = {}): Row => [
  'memberships',
  {
    ...{ id, org_id, user_id: `u-${id}`, role: 'member', status: 'active', full_name },
    ...{ email: `${id}@example.com`, can_manage_projects: 0, ...more },
  },
]

/**
 * The app for Ann, `me-o1`, in Halden Works. "Website" (WEB) has Ann as `on`, Bob, Gus who is a guest and
 * its manager Mia. "Mobile app" (MOB) is somebody else's, and "Old shop" (OLD), with Ann on it, is archived.
 */
export async function projectApp(
  path: string,
  {
    role = 'member',
    manages = 0,
    on = 'member',
    more = [],
  }: { role?: Role; manages?: 0 | 1; on?: ProjectRole | null; more?: Row[] } = {},
) {
  const app = await setupApp()
  await app.signIn()
  const [org, me] = company(role) as [Row, Row]
  await app.receive([
    org,
    [me[0], { ...me[1], can_manage_projects: manages }],
    colleague('boss', 'Mia Stone', { can_manage_projects: 1 }),
    colleague('bob', 'Bob Ray', { title: 'Designer' }),
    colleague('gus', 'Gus Vale', { role: 'guest' }),
    colleague('eve', 'Eve Hart'),
    colleague('left', 'Lee Gone', { status: 'deactivated' }),
    project('web', 'Website', 'WEB'),
    // Those that Ann may not see are not on her device.
    ...(role === 'admin' ? [project('mob', 'Mobile app', 'MOB', { colour: 'teal' }), member('mob', 'boss', 'manager')] : []),
    project('old', 'Old shop', 'OLD', { archived_at: '2026-11-03T09:00:00.000Z', colour: 'plum' }),
    member('old', 'me-o1'),
    member('old', 'boss', 'manager'),
    ...(on ? [member('web', 'me-o1', on)] : []),
    member('web', 'boss', 'manager'),
    member('web', 'bob'),
    member('web', 'gus'),
    ...statuses('web'),
    ...more,
  ])
  const page = app.open(`/c/halden-works${path}`)
  await screen.findByRole('navigation', { name: 'Main' })
  const rows = (sql: string) => app.db().getAll<Record<string, string | number | null>>(sql)
  return {
    ...app,
    ...page,
    rows,
    /** Waits until the local database says so. */
    stored: (sql: string, expected: unknown) => waitFor(async () => expect(await rows(sql)).toEqual(expected)),
    bring: (...rows: Row[]) => act(() => app.receive(rows)),
    /** A change by the server. */
    sync: (sql: string) =>
      act(async () => {
        await app.db().writeTransaction(async (tx) => {
          await tx.execute(sql)
          await tx.execute('delete from ps_crud')
        })
      }),
  }
}
