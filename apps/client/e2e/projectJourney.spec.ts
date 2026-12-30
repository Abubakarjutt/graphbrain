import { expect, type Page } from '@playwright/test'
import { signIn, test } from './device'
import { createAdmin, createMember, sql } from './stack'
import { badge } from './steps'

/*
 * Stage 2a as a journey in the web app: a manager makes a project, a member works on it with no
 * network, and once both are online again they have the same board. The Mac app does the same in
 * apps/desktop/e2e/journey.spec.ts.
 */

const side = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const lane = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const titlesOf = async (page: Page, name: string) =>
  (await lane(page, name).getByRole('link').allTextContents()).map((one) => one.trim()).filter(Boolean)
const board = async (page: Page) => {
  const result: Record<string, string[]> = {}
  for (const name of ['To do', 'In progress', 'In review', 'Done']) result[name] = await titlesOf(page, name)
  return result
}

const menu = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'More about this project' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

async function createProject(page: Page, name: string) {
  await side(page).getByRole('button', { name: 'New project' }).click()
  await page.getByRole('dialog', { name: 'New project' }).getByLabel('Name').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

/** Opens the quick-add of a status, types a title, and waits for the card before closing it. */
const addTask = async (page: Page, status: string, title: string) => {
  await page.getByRole('button', { name: `Add a task to ${status}` }).click()
  await page.getByRole('textbox', { name: 'Title of the new task' }).fill(title)
  await page.keyboard.press('Enter')
  await expect.poll(() => titlesOf(page, status)).toContain(title)
  await page.keyboard.press('Escape')
}

/** The first task of an empty project, through the dialog: the lanes only appear once a task exists. */
const firstTask = async (page: Page, title: string) => {
  await page.getByRole('button', { name: 'New task' }).last().click()
  const dialog = page.getByRole('dialog', { name: 'New task' })
  await dialog.getByLabel('Title').fill(title)
  await dialog.getByRole('button', { name: 'Create task' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => titlesOf(page, 'To do')).toContain(title)
}

test('a manager makes a project, a member works on it offline, and both end up with the same', async ({ device }) => {
  const ann = await createAdmin('Acme')
  const bob = await createMember(ann.orgId)
  await sql`update profiles set full_name = 'Ann Lee' where id = ${ann.id}`
  await sql`update profiles set full_name = 'Bob Ray' where id = ${bob.id}`

  const annsPage = await signIn(await device(), ann)
  const bobsDevice = await device()
  const bobsPage = await signIn(bobsDevice, bob)

  // Ann makes the project, puts Bob on it, and writes the first task.
  await createProject(annsPage, 'Website')
  await expect(annsPage).toHaveURL(/\/p\/WEB$/)
  await menu(annsPage, 'Project settings')
  const people = annsPage.getByRole('region', { name: 'People', exact: true })
  await people.getByLabel('Add a person').selectOption('Bob Ray')
  await expect(people.getByRole('button', { name: 'Role of Bob Ray: Member' })).toBeVisible()
  // Settings is its own page; back to the board for the first task.
  await side(annsPage).getByRole('link', { name: 'Website' }).click()
  await firstTask(annsPage, 'Plan')

  // The project reaches Bob, who opens it and sees the task.
  await expect(side(bobsPage).getByRole('link', { name: 'Website' })).toBeVisible()
  await side(bobsPage).getByRole('link', { name: 'Website' }).click()
  await expect(lane(bobsPage, 'To do')).toBeVisible()
  await expect.poll(() => titlesOf(bobsPage, 'To do')).toContain('Plan')

  // Bob loses the network and works anyway.
  await bobsDevice.setOffline(true)
  await expect(badge(bobsPage)).toHaveText('Offline')
  await addTask(bobsPage, 'To do', 'Offline note')
  await expect(badge(bobsPage)).toHaveText(/^Offline, 1 to upload$/)

  // Ann, still online, adds a task of her own.
  await addTask(annsPage, 'To do', 'Server note')

  // Bob is back, and the two boards agree.
  await bobsDevice.setOffline(false)
  await expect(badge(bobsPage)).toHaveText('Synced')
  await expect(badge(annsPage)).toHaveText('Synced')
  await expect
    .poll(async () => JSON.stringify(await board(annsPage)) === JSON.stringify(await board(bobsPage)))
    .toBe(true)
  const todo = (await board(annsPage))['To do']!
  expect(todo).toEqual(expect.arrayContaining(['Plan', 'Offline note', 'Server note']))
  expect(todo).toHaveLength(3)
})