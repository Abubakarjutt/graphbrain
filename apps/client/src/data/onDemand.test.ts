import { expect, it, vi } from 'vitest'
import { onServer, projectDevice, receive } from '../../test/projects'
import { openProject, type OpenProject } from './onDemand'

async function setup(...args: Parameters<typeof projectDevice>) {
  const on = await projectDevice(...args)
  const asked: { name: string; params: unknown; ttl?: number; open: boolean }[] = []
  vi.spyOn(on.db, 'syncStream').mockImplementation(
    (name, params) =>
      ({
        subscribe: async ({ ttl }: { ttl: number }) => {
          const one = { name, params, ttl, open: true }
          asked.push(one)
          return { unsubscribe: () => void (one.open = false) }
        },
      }) as never,
  )
  return { ...on, asked }
}
const until = (project: OpenProject, state: string) => vi.waitFor(() => expect(project.state.get()).toBe(state))
const week = 7 * 24 * 60 * 60

it('asks for nothing when the project syncs by itself', async () => {
  const { actor, asked } = await setup()
  const project = openProject(actor, 'p1')
  await until(project, 'ready')
  expect(asked).toEqual([])
  project.close()
})

it.each([
  ['an archived one', 'p2', {}],
  ['one that an admin is not on', 'p3', { role: 'admin' }],
] as const)('asks for %s, until it is closed', async (_, id, who) => {
  const { actor, asked, db } = await setup(who)
  const project = openProject(actor, id)
  await vi.waitFor(() =>
    expect(asked).toEqual([{ name: 'project_open', params: { project_id: id }, ttl: week, open: true }]),
  )
  expect(project.state.get()).toBe('loading')
  await receive(db, [['project_statuses', { id: 's', org_id: 'o1', project_id: id, name: 'To do', position: 'V' }]])
  await until(project, 'ready')
  project.close()
  expect(asked[0]!.open).toBe(false)
})

it('says that there is no such project, which looks the same as one without access', async () => {
  const { actor, asked, db } = await setup()
  vi.spyOn(db, 'currentStatus', 'get').mockReturnValue({ hasSynced: true } as never)
  const project = openProject(actor, 'nothing')
  await until(project, 'missing')
  expect(asked).toEqual([])
  project.close()
})

it('follows it: archived, or the person removed, while it is open', async () => {
  const { actor, asked, db } = await setup()
  const project = openProject(actor, 'p1')
  await until(project, 'ready')
  await onServer(db, "update projects set archived_at = '2026-12-28' where id = 'p1'")
  await vi.waitFor(() => expect(asked).toHaveLength(1))
  await onServer(db, "update projects set archived_at = null where id = 'p1'")
  await onServer(db, "delete from projects where id = 'p1'")
  vi.spyOn(db, 'currentStatus', 'get').mockReturnValue({ hasSynced: true } as never)
  await onServer(db, "delete from project_members where project_id = 'p1'")
  await until(project, 'missing')
  expect(asked).toHaveLength(1)
  project.close()
})

it('lets go of a subscription that arrives after it was closed', async () => {
  const { actor, asked } = await setup()
  openProject(actor, 'p2').close()
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(asked.filter(({ open }) => open)).toEqual([])
})
