import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import type { Attachment } from '../src'
import { test as base } from './fixtures'
import { createAdmin, createMember, network, sql, type Person } from './stack'

type Network = Awaited<ReturnType<typeof network>>

// Files of tasks with the real IndexedDB, sync, write API and Supabase Storage.
const test = base.extend<{ net: Network; open: () => Promise<Page> }>({
  net: async ({}, use) => {
    const net = await network()
    await use(net)
    net.close()
  },
  open: async ({ context, net }, use) => {
    await context.addInitScript((config) => void (window.testConfig = config), net.config)
    await use(async () => {
      const page = await context.newPage()
      await page.goto('/')
      return page
    })
  },
})

const phase = (page: Page) => page.getByTestId('phase')
const sync = (page: Page) => page.getByTestId('sync')

async function signIn(page: Page, { email, password }: Person) {
  await expect(phase(page)).toHaveText('signed_out')
  await page.evaluate(([e, p]) => window.app.signIn(e!, p!), [email, password])
  await expect(phase(page)).toHaveText('open')
  await expect(sync(page)).toHaveText('synced')
  // The first sync can be from just before the test made the company.
  await expect.poll(() => page.evaluate(() => window.app.query('select id from memberships'))).not.toEqual([])
}

/** A task in a project that all of these people are on. */
async function addTask(people: Person[]) {
  const org_id = people[0]!.orgId
  const [project_id, status, id] = [randomUUID(), randomUUID(), randomUUID()]
  const members = await sql<{ id: string }[]>`select id from memberships
    where org_id = ${org_id} and user_id in ${sql(people.map((one) => one.id))}`
  const by = { created_by_membership_id: members[0]!.id }
  await sql`insert into projects ${sql({ id: project_id, org_id, name: 'Website', key: 'WEB', colour: 'blue', ...by })}`
  await sql`insert into project_members ${sql(
    members.map((one) => ({ id: randomUUID(), org_id, project_id, membership_id: one.id, role: 'member' })),
  )}`
  const column = { name: 'To do', category: 'not_started', colour: 'grey', position: 'V' }
  await sql`insert into project_statuses ${sql({ id: status, org_id, project_id, ...column })}`
  await sql`insert into tasks ${sql({ id, org_id, project_id, title: 'One', status_id: status, position: 'V', ...by })}`
  return { id, org_id, project_id }
}
type Task = Awaited<ReturnType<typeof addTask>>
const addFile = (page: Page, task: Task, name: string, content: string) =>
  page.evaluate(([one, called, text]) => window.app.addFile(one, called, text), [task, name, content] as const)
const filesHere = async (page: Page) =>
  (await page.evaluate(() => window.app.query('select * from attachments order by name'))) as (Attachment & { name: string })[]
const read = (page: Page, file: Awaited<ReturnType<typeof filesHere>>[number]) =>
  page.evaluate((one) => window.app.readFile(one), file)
const inStorage = async (path: string) =>
  (await sql`select from storage.objects where bucket_id = 'task-files' and name = ${path}`).length
/** What this device keeps, of anybody. */
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const request = indexedDB.open('graphbrain-files')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const count = db.transaction('files').objectStore('files').count()
          count.onsuccess = () => (db.close(), resolve(count.result))
        }
      }),
  )

test('a file added offline survives a restart, uploads later, and leaves at sign-out', async ({ open, net }) => {
  const person = await createAdmin('Files')
  const task = await addTask([person])
  let page = await open()
  await signIn(page, person)
  net.unplug()
  await expect(sync(page)).toHaveText('offline 0')
  await addFile(page, task, 'plan.txt', 'made offline')
  await expect(sync(page)).toHaveText('offline 1')
  await page.close()

  page = await open()
  await expect(sync(page)).toHaveText('offline 1')
  const [file] = await filesHere(page)
  expect(await read(page, file!)).toBe('made offline')
  expect(await page.evaluate(() => window.app.signOut({ discardPending: false }))).toEqual({ done: false, pending: 1 })
  expect(await inStorage(file!.path)).toBe(0)

  net.plug()
  await expect(sync(page)).toHaveText('synced')
  await expect.poll(() => page.evaluate((id) => window.app.fileState(id), file!.id)).toBe('ready')
  expect(await inStorage(file!.path)).toBe(1)
  expect(await kept(page)).toBe(1)
  expect(await page.evaluate(() => window.app.signOut({ discardPending: false }))).toEqual({ done: true, pending: 0 })
  expect(await kept(page)).toBe(0)
})

test('a file somebody else added is kept once opened, until the project is lost', async ({ open, net }) => {
  const [admin, person] = await createAdmin('Files').then(async (one) => [one, await createMember(one.orgId)] as const)
  const task = await addTask([admin, person])
  let page = await open()
  await signIn(page, admin)
  await addFile(page, task, 'a.txt', 'from the admin')
  await expect.poll(async () => (await filesHere(page)).length).toBe(1)
  await expect(sync(page)).toHaveText('synced')
  await expect.poll(async () => inStorage((await filesHere(page))[0]!.path)).toBe(1)
  expect(await page.evaluate(() => window.app.signOut({ discardPending: false }))).toEqual({ done: true, pending: 0 })
  await signIn(page, person)
  await expect.poll(async () => (await filesHere(page)).length).toBe(1)
  const [file] = await filesHere(page)
  expect(await kept(page)).toBe(0)
  expect(await read(page, file!)).toBe('from the admin')
  net.unplug()
  await page.close()

  page = await open()
  await expect(phase(page)).toHaveText('open')
  expect(await read(page, file!)).toBe('from the admin')
  await sql`delete from project_members where project_id = ${task.project_id}`
  net.plug()
  await expect.poll(() => filesHere(page)).toEqual([])
  await expect.poll(() => kept(page)).toBe(0)
  expect(await read(page, file!)).toBe('(This file is not uploaded yet, or it was removed.)')
})
