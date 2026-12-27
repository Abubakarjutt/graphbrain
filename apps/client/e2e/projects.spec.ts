import { expect, type BrowserContext, type Page } from '@playwright/test'
import { test as base } from './fixtures'
import { createAdmin, createMember, network, sql, type Person } from './stack'

/*
 * Two devices with the real database, sync and write API: numbers 1, 2, 3 and 5 of "Review focus" in
 * docs/superpowers/plans/2026-12-26-stage-2a-projects.md. The editor is the one of the app.
 */

type Network = Awaited<ReturnType<typeof network>>
type Device = { page: Page; net: Network; person: Person; me: string }

const test = base.extend<{ device: (person: Person) => Promise<Device> }>({
  device: async ({ context, secondContext }, use) => {
    const free = [context, secondContext]
    const nets: Network[] = []
    await use(async (person) => {
      const net = await network()
      nets.push(net)
      const page = await start(free.shift()!, net)
      await expect(phase(page)).toHaveText('signed_out')
      await page.evaluate(([e, p]) => window.app.signIn(e!, p!), [person.email, person.password])
      await expect(sync(page)).toHaveText('synced')
      const mine = () => page.evaluate((id) => window.app.query(`select id from memberships where user_id = '${id}'`), person.id)
      await expect.poll(mine).toHaveLength(1)
      return { page, net, person, me: String((await mine())[0]!.id) }
    })
    for (const net of nets) net.close()
  },
})

async function start(context: BrowserContext, { config }: Network) {
  await context.addInitScript((one) => void (window.testConfig = one), config)
  const page = await context.newPage()
  await page.goto('/')
  return page
}

const phase = (page: Page) => page.getByTestId('phase')
const sync = (page: Page) => page.getByTestId('sync')
const editor = (page: Page) => page.getByRole('textbox', { name: 'Description' })
const change = ({ page, person }: Device, name: string, values: object) =>
  page.evaluate(([what, org, one]) => window.app.change(what, org, one), [name, person.orgId, values] as const)
const query = ({ page }: Device, text: string) => page.evaluate((one) => window.app.query(one), text)
const column = async (device: Device, status: string) =>
  (await query(device, `select title from tasks where status_id = '${status}' and deleted_at is null order by position, id`)).map(
    ({ title }) => title,
  )
/** Not with Home, which does not move the cursor in WebKit on a Mac. */
const toStart = async (page: Page) => {
  for (const _ of (await editor(page).textContent())!) await page.keyboard.press('ArrowLeft')
}
const show = ({ page, person, me }: Device, taskId: string) =>
  page.evaluate(([org, id, mine]) => window.app.showDescription(org, id, mine), [person.orgId, taskId, me] as const)
const unplug = async (...devices: Device[]) => {
  for (const { net, page } of devices) {
    net.unplug()
    await expect(sync(page)).toHaveText(/^offline/)
  }
}
const refusals = (device: Device) =>
  query(device, 'select reason_code, payload from write_rejections order by created_at') as Promise<
    { reason_code: string; payload: string }[]
  >
const nothingWaits = (device: Device) => expect.poll(() => query(device, 'select id from ps_crud')).toEqual([])

/** Ann runs the project, and Bob is on it. */
async function team(device: (person: Person) => Promise<Device>) {
  const admin = await createAdmin('Projects')
  const [ann, bob] = [await device(admin), await device(await createMember(admin.orgId))]
  const projectId = await change(ann, 'createProject', { name: 'Website', key: 'WEB', colour: 'sky' })
  await change(ann, 'addProjectMember', { projectId, membershipId: bob.me })
  const statuses = async (one: Device) =>
    Object.fromEntries(
      (await query(one, `select id, name from project_statuses where project_id = '${projectId}'`)).map(({ id, name }) => [name, id]),
    ) as Record<string, string>
  await expect.poll(async () => Object.keys(await statuses(bob)).length).toBe(4)
  const status = await statuses(ann)
  return { ann, bob, projectId, todo: status['To do']!, doing: status['In progress']!, done: status.Done! }
}
const addTask = async (ann: Device, bob: Device, values: object) => {
  const id = await change(ann, 'createTask', values)
  await expect.poll(() => query(bob, `select number from tasks where id = '${id}'`)).toEqual([{ number: expect.any(Number) }])
  return id
}

test('text typed offline is kept when the task went to somebody else, and nobody else sees it', async ({ device }) => {
  const { ann, bob, projectId } = await team(device)
  const id = await addTask(ann, bob, { projectId, title: 'Plan', assigneeId: bob.me })
  for (const one of [ann, bob]) await show(one, id)
  await editor(ann.page).click()
  await ann.page.keyboard.type('Shared')
  await expect(editor(bob.page)).toHaveText('Shared')

  await unplug(bob)
  await editor(bob.page).click()
  await bob.page.keyboard.press('End')
  await bob.page.keyboard.type(' and mine')
  await expect.poll(async () => (await query(bob, 'select id from ps_crud')).length).toBeGreaterThan(0)
  const queued = (await query(bob, 'select id from ps_crud')).length
  await toStart(bob.page)
  await bob.page.keyboard.press('Delete') // a row that the server would take by itself
  await bob.page.keyboard.type('later ')
  await expect.poll(async () => (await query(bob, 'select id from ps_crud')).length).toBeGreaterThan(queued)
  await change(ann, 'updateTask', { id, assigneeId: ann.me })
  await expect.poll(async () => (await sql`select from tasks where id = ${id} and assignee_membership_id = ${ann.me}`).length).toBe(1)

  bob.net.plug()
  await expect(editor(bob.page)).toHaveText('Shared')
  await nothingWaits(bob)
  await expect.poll(async () => (await refusals(bob)).map((one) => one.reason_code)).toEqual(['forbidden'])
  const kept = await query(bob, 'select reason from unsent_changes')
  expect(kept.length).toBeGreaterThan(0)
  expect(new Set(kept.map(({ reason }) => reason))).toEqual(new Set(['earlier_refused']))
  await expect(editor(ann.page)).toHaveText('Shared')

  // The next text of either arrives.
  await editor(ann.page).click()
  await ann.page.keyboard.press('End')
  await ann.page.keyboard.type(' again')
  await expect(editor(bob.page)).toHaveText('Shared again')
})

test('somebody removed from a project loses its rows, and what they had queued is refused', async ({ device }) => {
  const { ann, bob, projectId, doing } = await team(device)
  const id = await addTask(ann, bob, { projectId, title: 'Plan', assigneeId: bob.me })
  await change(ann, 'addComment', { taskId: id, body: 'Hello' })
  await expect.poll(() => query(bob, 'select body from comments')).toEqual([{ body: 'Hello' }])

  await unplug(bob)
  await change(bob, 'moveTask', { id, statusId: doing, before: null, after: null })
  await change(bob, 'addComment', { taskId: id, body: 'From the train' })
  await change(bob, 'createTask', { projectId, title: 'Another' })
  await change(ann, 'removeProjectMember', { projectId, membershipId: bob.me })
  await expect.poll(async () => (await sql`select from project_members where project_id = ${projectId}`).length).toBe(1)

  bob.net.plug()
  await expect.poll(() => refusals(bob)).toHaveLength(3)
  await nothingWaits(bob)
  for (const table of ['projects', 'project_members', 'project_statuses', 'tasks', 'comments']) {
    await expect.poll(() => query(bob, `select id from ${table}`)).toEqual([])
  }
  expect((await refusals(bob)).map(({ payload }) => payload).join()).toContain('From the train')
  const [task] = await sql`select status_id, assignee_membership_id from tasks where project_id = ${projectId}`
  expect(task!.status_id).not.toBe(doing)
  expect((await sql`select from tasks where project_id = ${projectId}`).length).toBe(1)
  expect((await sql`select from comments where task_id = ${id}`).length).toBe(1)
})

test('two devices that move the same cards and write in one description offline end up the same', async ({ device }) => {
  const { ann, bob, projectId, todo } = await team(device)
  const ids: string[] = []
  for (const title of ['A', 'B', 'C', 'D']) ids.push(await addTask(ann, bob, { projectId, title, assigneeId: bob.me }))
  const [a, b, c, d] = ids as [string, string, string, string]
  for (const one of [ann, bob]) await show(one, a)
  await editor(ann.page).click()
  await ann.page.keyboard.type('Middle')
  await expect(editor(bob.page)).toHaveText('Middle')

  await unplug(ann, bob)
  const move = (one: Device, id: string, before: string | null, after: string | null) =>
    change(one, 'moveTask', { id, statusId: todo, before, after })
  // Both put a card between A and B, where they get the same position.
  await move(ann, c, a, b)
  await move(bob, d, a, b)
  await editor(ann.page).click()
  await toStart(ann.page)
  await ann.page.keyboard.type('Ann ')
  await editor(bob.page).click()
  await bob.page.keyboard.press('End')
  await bob.page.keyboard.type(' Bob')
  await bob.page.waitForTimeout(700) // so that undo takes back only what comes next
  await bob.page.keyboard.type(' oops')
  await bob.page.keyboard.press('ControlOrMeta+z')
  await expect(editor(bob.page)).toHaveText('Middle Bob')

  for (const { net } of [ann, bob]) net.plug()
  for (const one of [ann, bob]) {
    await expect(editor(one.page)).toHaveText('Ann Middle Bob')
    await nothingWaits(one)
    await expect(sync(one.page)).toHaveText('synced')
  }
  await expect.poll(async () => JSON.stringify(await column(bob, todo)) === JSON.stringify(await column(ann, todo))).toBe(true)
  const order = await column(ann, todo)
  expect([...order].sort()).toEqual(['A', 'B', 'C', 'D'])
  expect([order[0], order[3]]).toEqual(['A', 'B'])
  // Between two at the same position there is still a place for the next.
  await move(bob, b, a, null)
  await expect.poll(async () => (await column(ann, todo))[1]).toBe('B')
})

test('nothing gets stuck: no manager left, a status in use, a project archived meanwhile', async ({ device }) => {
  const { ann, bob, projectId, todo, doing } = await team(device)
  const id = await addTask(ann, bob, { projectId, title: 'Plan', assigneeId: bob.me })
  await expect(change(ann, 'removeProjectMember', { projectId, membershipId: ann.me })).rejects.toThrow(/at least one manager/)

  // Ann deletes a status offline that Bob gives a task meanwhile.
  await unplug(ann)
  await change(ann, 'deleteStatus', { id: doing, moveTo: todo })
  await change(bob, 'moveTask', { id, statusId: doing, before: null, after: null })
  await expect.poll(async () => (await sql`select from tasks where id = ${id} and status_id = ${doing}`).length).toBe(1)
  ann.net.plug()
  await expect.poll(async () => (await refusals(ann)).map((one) => one.reason_code)).toEqual(['invalid'])
  await expect.poll(() => column(ann, doing)).toEqual(['Plan']) // it is back, with the task
  await change(ann, 'deleteStatus', { id: doing, moveTo: todo })
  await expect.poll(() => query(bob, `select id from project_statuses where id = '${doing}'`)).toEqual([])
  await expect.poll(() => column(bob, todo)).toEqual(['Plan'])

  // The project is archived while Bob is offline.
  await unplug(bob)
  await change(bob, 'updateTask', { id, title: 'Offline title' })
  await change(ann, 'archiveProject', { id: projectId })
  await expect.poll(async () => (await sql`select from projects where id = ${projectId} and archived_at is not null`).length).toBe(1)
  bob.net.plug()
  await expect.poll(async () => (await refusals(bob)).map((one) => one.reason_code)).toEqual(['project_archived'])
  await nothingWaits(bob)

  // Its content left the device, and comes when it is opened.
  await expect.poll(() => query(bob, 'select id from tasks')).toEqual([])
  expect(await query(bob, 'select name from projects')).toEqual([{ name: 'Website' }])
  await bob.page.evaluate(([org, one]) => window.app.openProject(org, one), [bob.person.orgId, projectId] as const)
  await expect.poll(() => bob.page.evaluate(() => window.app.projectState())).toBe('ready')
  await expect.poll(() => query(bob, 'select title from tasks')).toEqual([{ title: 'Plan' }])
  await bob.page.evaluate(() => window.app.closeProject())
  expect(await query(bob, 'select title from tasks')).toEqual([{ title: 'Plan' }])
})

test('a task goes to the bin with its subtasks, and a manager gets all of them back', async ({ device }) => {
  const { ann, bob, projectId } = await team(device)
  const id = await change(bob, 'createTask', { projectId, title: 'Mine', assigneeId: bob.me })
  await change(bob, 'createTask', { projectId, title: 'Below', parentId: id, assigneeId: bob.me })
  const live = (one: Device) => query(one, 'select title from tasks where deleted_at is null order by title')
  await expect.poll(() => live(ann)).toEqual([{ title: 'Below' }, { title: 'Mine' }])
  await change(bob, 'binTask', { id })
  await expect.poll(() => live(ann)).toEqual([])
  await change(ann, 'restoreTask', { id })
  await expect.poll(() => live(bob)).toEqual([{ title: 'Below' }, { title: 'Mine' }])
  for (const one of [ann, bob]) {
    await nothingWaits(one)
    expect(await refusals(one)).toEqual([])
  }
})

test('the server puts one row in place of many while two people have it open, and keeps versions', async ({ device }) => {
  test.setTimeout(240_000)
  const { ann, bob, projectId } = await team(device)
  const id = await addTask(ann, bob, { projectId, title: 'Plan', assigneeId: bob.me })
  for (const one of [ann, bob]) await show(one, id)
  await editor(bob.page).click()
  await bob.page.keyboard.type('Secret plan')
  await expect(editor(ann.page)).toHaveText('Secret plan')

  /** The job runs every minute, for rows older than an hour. */
  const compacted = async () => {
    await nothingWaits(bob)
    await sql`update task_updates set created_at = now() - interval '2 hours' where task_id = ${id}`
    await expect
      .poll(() => sql`select author_membership_id as by from task_updates where task_id = ${id}`, { timeout: 90_000 })
      .toEqual([{ by: null }])
    for (const one of [ann, bob]) {
      await expect.poll(() => query(one, 'select author_membership_id as by from task_updates')).toEqual([{ by: null }])
    }
  }
  await compacted()
  for (const one of [ann, bob]) await expect(editor(one.page)).toHaveText('Secret plan')

  // The same editors go on.
  for (let n = 0; n < 'Secret plan'.length; n += 1) await bob.page.keyboard.press('Backspace')
  await bob.page.keyboard.type('Plan')
  await expect(editor(ann.page)).toHaveText('Plan')
  await compacted()
  await expect(editor(bob.page)).toHaveText('Plan')
  expect(await refusals(bob)).toEqual([])

  const history = ({ page, person }: Device) =>
    page.evaluate(([org, one]) => window.app.history(org!, one!), [person.orgId, id])
  const purge = ({ page, person }: Device) =>
    page.evaluate(([org, one]) => window.app.purgeHistory(org!, one!), [person.orgId, id])
  expect(await history(bob)).toEqual(['Plan', 'Secret plan'])
  await expect(purge(bob)).rejects.toThrow(/not allowed/)
  await purge(ann)
  expect(await history(ann)).toEqual([])
  await sql`update memberships set role = 'guest' where id = ${bob.me}`
  await expect(history(bob)).rejects.toThrow(/not allowed/)
  await expect(editor(ann.page)).toHaveText('Plan')
  await unplug(ann)
  await expect(history(ann)).rejects.toThrow(/cannot be reached/)
})
