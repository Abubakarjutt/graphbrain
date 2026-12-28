import { DEFAULT_STATUSES } from '@graphbrain/domain'
import { describe, expect, it } from 'vitest'
import { onServer, projectDevice, receive, saved, task } from '../../test/projects'
import {
  addProjectMember,
  archiveProject,
  COLOURS,
  createProject,
  deleteLabel,
  deleteStatus,
  removeProjectMember,
  saveLabel,
  saveStatus,
  setMemberRole,
  unarchiveProject,
  updateProject,
} from './projects'
import { linkId } from './tasks'

const asManager = () => projectDevice({ manages: 1, on: 'manager' })

describe('createProject', () => {
  it('queues the project, then its creator as manager, then statuses with colours, in one transaction', async () => {
    const { actor, queue } = await projectDevice({ manages: 1 })
    const { id } = saved(await createProject(actor, { name: ' Intranet ', key: 'INT', colour: 'teal' }))
    const [ops, ...more] = await queue()
    expect(more).toEqual([])
    expect(ops!.map(({ op, table }) => `${op} ${table}`)).toEqual([
      ...['PUT projects', 'PUT project_members'],
      ...DEFAULT_STATUSES.map(() => 'PUT project_statuses'),
    ])
    expect(ops![0]).toEqual({
      ...{ op: 'PUT', table: 'projects', id },
      data: { org_id: 'o1', name: 'Intranet', key: 'INT', colour: 'teal', created_by_membership_id: 'me' },
    })
    expect(ops![1]!.data).toEqual({ org_id: 'o1', project_id: id, membership_id: 'me', role: 'manager' })
    const statuses = ops!.slice(2).map(({ data }) => data!)
    expect(statuses.map(({ name, category }) => ({ name, category }))).toEqual(DEFAULT_STATUSES)
    for (const { colour, project_id } of statuses) {
      expect(COLOURS).toContain(colour)
      expect(project_id).toBe(id)
    }
    const positions = statuses.map(({ position }) => String(position))
    expect([...new Set(positions)].sort()).toEqual(positions)
  })

  it('is for admins and people with the permission, and never for guests', async () => {
    const project = { name: 'A', key: 'AB', colour: 'sky' } as const
    const member = await projectDevice()
    await member.refused(createProject(member.actor, project), /not allowed/)
    const guest = await projectDevice({ role: 'guest', manages: 1 })
    await guest.refused(createProject(guest.actor, project), /not allowed/)
    const admin = await projectDevice({ role: 'admin' })
    saved(await createProject(admin.actor, project))
  })

  it('says which field is wrong', async () => {
    const { actor } = await projectDevice({ manages: 1 })
    expect(await createProject(actor, { name: ' ', key: 'AB', colour: 'sky' })).toMatchObject({ ok: false, field: 'name' })
    expect(await createProject(actor, { name: 'A', key: 'a', colour: 'sky' })).toMatchObject({ ok: false, field: 'key' })
  })
})

describe('changing a project', () => {
  it('sends only what is different', async () => {
    const { actor, queue } = await asManager()
    saved(await updateProject(actor, { id: 'p1', name: 'Site', key: 'WEB' }))
    expect(await queue()).toEqual([[{ op: 'PATCH', table: 'projects', id: 'p1', data: { name: 'Site' } }]])
    expect(await updateProject(actor, { id: 'p1', name: 'Site' })).toMatchObject({ changed: false })
  })

  it('archives and restores it, and refuses everything else while it is archived', async () => {
    const { actor, db, uploaded, refused } = await asManager()
    saved(await archiveProject(actor, { id: 'p1' }))
    expect(await db.get("select archived_at from projects where id = 'p1'")).toEqual({ archived_at: expect.any(String) })
    expect(await archiveProject(actor, { id: 'p1' })).toMatchObject({ changed: false })
    await uploaded()
    await refused(updateProject(actor, { id: 'p1', name: 'Site' }), /archived/)
    await refused(saveLabel(actor, { projectId: 'p1', name: 'New' }), /archived/)
    await refused(addProjectMember(actor, { projectId: 'p1', membershipId: 'eve' }), /archived/)
    saved(await unarchiveProject(actor, { id: 'p1' }))
    saved(await updateProject(actor, { id: 'p1', name: 'Site' }))
  })

  it.each([
    ['a member', {}],
    ['a manager without the permission', { on: 'manager' }],
    ['a guest', { role: 'guest', on: 'manager', manages: 1 }],
  ] as const)('is not for %s', async (_, who) => {
    const { actor, refused } = await projectDevice(who)
    await refused(updateProject(actor, { id: 'p1', name: 'Site' }), /not allowed/)
    await refused(archiveProject(actor, { id: 'p1' }), /not allowed/)
    await refused(addProjectMember(actor, { projectId: 'p1', membershipId: 'eve' }), /not allowed/)
    await refused(saveStatus(actor, { id: 'todo', projectId: 'p1', name: 'Later' }), /not allowed/)
    await refused(deleteStatus(actor, { id: 'doing', moveTo: 'todo' }), /not allowed/)
    await refused(deleteLabel(actor, { id: 'bug' }), /not allowed/)
  })

  it('is for admins who are not on it', async () => {
    const { actor } = await projectDevice({ role: 'admin', on: null })
    saved(await updateProject(actor, { id: 'p3', name: 'Phone' }))
  })
})

describe('people of a project', () => {
  it('are added once, given a role and removed', async () => {
    const { actor, queue } = await asManager()
    const { id } = saved(await addProjectMember(actor, { projectId: 'p1', membershipId: 'eve' }))
    // The same on every device: the server finds the row by it although another device was first.
    expect(id).toBe(await linkId('p1', 'eve'))
    expect(await addProjectMember(actor, { projectId: 'p1', membershipId: 'eve' })).toMatchObject({ id, changed: false })
    saved(await removeProjectMember(actor, { projectId: 'p1', membershipId: 'bob' }))
    expect(await removeProjectMember(actor, { projectId: 'p1', membershipId: 'bob' })).toMatchObject({ changed: false })
    expect(await queue()).toEqual([
      [{ op: 'PUT', table: 'project_members', id, data: { org_id: 'o1', project_id: 'p1', membership_id: 'eve', role: 'member' } }],
      [{ op: 'DELETE', table: 'project_members', id: 'pm-bob' }],
    ])
  })

  it('manage it only with the permission, and never as guests', async () => {
    const { actor, db, refused } = await asManager()
    await refused(setMemberRole(actor, { projectId: 'p1', membershipId: 'bob', role: 'manager' }), /permission/)
    await refused(addProjectMember(actor, { projectId: 'p1', membershipId: 'eve', role: 'manager' }), /permission/)
    await onServer(db, "update memberships set can_manage_projects = 1 where id in ('bob', 'gus')")
    saved(await setMemberRole(actor, { projectId: 'p1', membershipId: 'bob', role: 'manager' }))
    await refused(setMemberRole(actor, { projectId: 'p1', membershipId: 'gus', role: 'manager' }), /guest/i)
    await refused(addProjectMember(actor, { projectId: 'p1', membershipId: 'left' }), /deactivated/)
  })

  it('always include somebody who can manage it', async () => {
    const { actor, db, refused } = await asManager()
    saved(await removeProjectMember(actor, { projectId: 'p1', membershipId: 'boss' }))
    await refused(removeProjectMember(actor, { projectId: 'p1', membershipId: 'me' }), /at least one manager/)
    await refused(setMemberRole(actor, { projectId: 'p1', membershipId: 'me', role: 'member' }), /at least one manager/)
    // One who lost the permission does not count.
    await receive(db, [['project_members', { id: 'x', org_id: 'o1', project_id: 'p1', membership_id: 'eve', role: 'manager' }]])
    await refused(removeProjectMember(actor, { projectId: 'p1', membershipId: 'me' }), /at least one manager/)
  })
})

describe('statuses', () => {
  it('are added at the end, or between two others, and changed', async () => {
    const { actor, queue, db } = await asManager()
    const order = async () =>
      (await db.getAll<{ name: string }>("select name from project_statuses where project_id = 'p1' order by position, id")).map((row) => row.name)
    const { id } = saved(await saveStatus(actor, { projectId: 'p1', name: 'Later', category: 'not_started' }))
    expect(await order()).toEqual(['To do', 'In progress', 'Done', 'Later'])
    expect((await queue())[0]![0]!.data).toMatchObject({ category: 'not_started', colour: 'stone' })
    saved(await saveStatus(actor, { projectId: 'p1', id, before: 'todo', after: 'doing' }))
    expect(await order()).toEqual(['To do', 'Later', 'In progress', 'Done'])
    saved(await saveStatus(actor, { projectId: 'p1', id, before: null, after: 'todo' }))
    expect(await order()).toEqual(['Later', 'To do', 'In progress', 'Done'])
    expect(await saveStatus(actor, { projectId: 'p1', id, name: 'Later', before: null, after: 'todo' })).toMatchObject({ changed: false })
  })

  it('always include one for work not started and one for finished work', async () => {
    const { actor, refused } = await asManager()
    await refused(saveStatus(actor, { projectId: 'p1', id: 'done', category: 'in_progress' }), /finished/)
    await refused(deleteStatus(actor, { id: 'todo', moveTo: 'doing' }), /not started/)
  })

  it('move all their tasks when they are deleted, those in the bin too', async () => {
    const { actor, db, queue, refused } = await asManager()
    await receive(db, [
      task('t1', { status_id: 'doing' }),
      task('t2', { status_id: 'doing', deleted_at: '2026-12-01T00:00:00Z' }),
      task('t3', { status_id: 'doing', parent_id: 't1' }),
      task('t4'),
    ])
    await refused(deleteStatus(actor, { id: 'doing', moveTo: 'doing' }), /another status/)
    await refused(deleteStatus(actor, { id: 'doing', moveTo: 'elsewhere' }), /another status/)
    saved(await deleteStatus(actor, { id: 'doing', moveTo: 'todo' }))
    expect(await queue()).toEqual([
      [
        ...['t1', 't2', 't3'].map((id) => ({ op: 'PATCH', table: 'tasks', id, data: { status_id: 'todo' } })),
        { op: 'DELETE', table: 'project_statuses', id: 'doing' },
      ],
    ])
  })

  it('move more tasks than fit in one transaction in several, and are deleted in the last', async () => {
    const { actor, db, queue } = await asManager()
    await receive(db, Array.from({ length: 900 }, (_, n) => task(`t${n}`, { status_id: 'doing' })))
    saved(await deleteStatus(actor, { id: 'doing', moveTo: 'todo' }))
    const all = await queue()
    expect(all.length).toBeGreaterThan(1)
    for (const ops of all) expect(ops.length).toBeLessThanOrEqual(500)
    expect(all.flat().filter(({ table }) => table === 'tasks')).toHaveLength(900)
    expect(all.at(-1)!.at(-1)).toMatchObject({ op: 'DELETE', table: 'project_statuses' })
  })
})

it('labels are added, changed and deleted', async () => {
  const { actor, queue } = await asManager()
  const { id } = saved(await saveLabel(actor, { projectId: 'p1', name: 'Idea', colour: 'plum' }))
  saved(await saveLabel(actor, { projectId: 'p1', id, name: 'Wish' }))
  saved(await deleteLabel(actor, { id: 'bug' }))
  expect((await queue()).flat()).toEqual([
    { op: 'PUT', table: 'project_labels', id, data: { org_id: 'o1', project_id: 'p1', name: 'Idea', colour: 'plum' } },
    { op: 'PATCH', table: 'project_labels', id, data: { name: 'Wish' } },
    { op: 'DELETE', table: 'project_labels', id: 'bug' },
  ])
})
