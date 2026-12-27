import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'
import { badge, goTo } from './steps'
import { addPeople, APP_URL, createAdmin, createMember, sql, type Person } from './stack'

test.use({ baseURL: APP_URL })

const side = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const menu = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'More about this project' }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

async function signIn(page: Page, { email, password }: Person) {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
}

async function createProject(page: Page, name: string) {
  await side(page).getByRole('button', { name: 'New project' }).click()
  await page.getByRole('dialog', { name: 'New project' }).getByLabel('Name').fill(name)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

test('a project is made, gets people, is archived and restored, for everybody on it', async ({ page, secondContext }) => {
  const ann = await createAdmin('Acme')
  const bob = await createMember(ann.orgId)
  await sql`update profiles set full_name = 'Bob Ray' where id = ${bob.id}`
  await signIn(page, ann)
  const other = await secondContext.newPage()
  await signIn(other, bob)
  await expect(side(other).getByText('No projects yet')).toBeVisible()
  await expect(side(other).getByRole('button', { name: 'New project' })).toHaveCount(0)

  await createProject(page, 'Website')
  await expect(page).toHaveURL(/\/p\/WEB$/)
  await menu(page, 'Project settings')
  const people = section(page, 'People')
  await people.getByLabel('Add a person').selectOption('Bob Ray')
  await expect(people.getByRole('button', { name: 'Role of Bob Ray: Member' })).toBeVisible()

  // It appears at Bob, who can look but not manage.
  await side(other).getByRole('link', { name: 'Website' }).click()
  await expect(other.getByRole('button', { name: '2 people on this project' })).toBeVisible()
  await other.goto(`${other.url()}/settings`)
  await expect(heading(other, 'Only a project manager can open this')).toBeVisible()

  await page.getByRole('button', { name: 'Archive project' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click()
  await expect(page.getByText('This project is archived.')).toBeVisible()
  await expect(side(other).getByRole('link', { name: 'Website' })).toHaveCount(0)
  await goTo(other, 'All projects')
  await other.getByRole('button', { name: /^Archived/ }).click()
  await other.getByRole('row', { name: /Website/ }).click()
  await expect(other.getByText(/nothing can be changed until a manager restores it/)).toBeVisible()

  await page.getByRole('button', { name: 'Restore project' }).first().click()
  await expect(side(other).getByRole('link', { name: 'Website' })).toBeVisible()
  await expect(other.getByText('This project is archived.')).toHaveCount(0)
  await expect(badge(page)).toHaveText('Synced')
  const stored = await sql`select p.name, p.key, p.archived_at,
      (select count(*)::int from project_members m where m.project_id = p.id) as people
    from projects p where p.org_id = ${ann.orgId}`
  expect([...stored]).toEqual([{ name: 'Website', key: 'WEB', archived_at: null, people: 2 }])
})

test('made and set up offline, it is there after a reload and uploads later, under a free key', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  await addPeople(ann.orgId, [{ name: 'Bob Ray' }])
  await signIn(page, ann)
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await createProject(page, 'Website')
  await menu(page, 'Project settings')
  await section(page, 'People').getByLabel('Add a person').selectOption('Bob Ray')
  const statuses = section(page, 'Statuses')
  await statuses.getByRole('button', { name: 'Move Done up' }).click()
  await expect(statuses.getByRole('button', { name: 'Move Done up' })).toBeFocused()
  await statuses.getByLabel('New status').fill('Waiting')
  await page.keyboard.press('Enter')
  await expect(statuses.getByRole('textbox', { name: 'Name of Waiting' })).toBeVisible()
  await section(page, 'Labels').getByLabel('New label').fill('Bug')
  await page.keyboard.press('Enter')
  await expect(section(page, 'Labels').getByRole('textbox', { name: 'Name of Bug' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Delete project' })).toHaveAttribute('aria-disabled', 'true')

  // Somebody else took the key in the meantime.
  await sql`insert into projects (id, org_id, name, key, colour, created_by_membership_id)
    select gen_random_uuid(), ${ann.orgId}, 'Web research', 'WEB', 'sky', id from memberships where user_id = ${ann.id}`
  await context.setOffline(false)
  await expect(badge(page)).toHaveText('Synced')
  await expect(page).toHaveURL(/\/p\/WEB2\/settings$/)
  await page.reload()
  await expect(statuses.getByRole('textbox')).toHaveCount(6) // five, and the new one
  const names = await statuses.getByRole('textbox', { name: /^Name of/ }).evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value))
  expect(names).toEqual(['To do', 'In progress', 'Waiting', 'Done', 'In review'])
})

test('an admin deletes a project for good after typing its name', async ({ page }) => {
  const ann = await createAdmin('Acme')
  await signIn(page, ann)
  await createProject(page, 'Website')
  await expect(badge(page)).toHaveText('Synced')
  await menu(page, 'Project settings')
  await page.getByRole('button', { name: 'Delete project' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete Website for good?' })
  await expect(dialog.getByRole('button', { name: 'Delete for good' })).toHaveAttribute('aria-disabled', 'true')
  await dialog.getByRole('textbox').fill('Website')
  await page.keyboard.press('Enter')
  await expect(heading(page, 'All projects')).toBeVisible()
  await expect(side(page).getByRole('link', { name: 'Website' })).toHaveCount(0)
  expect([...(await sql`select id from projects where org_id = ${ann.orgId}`)]).toEqual([])
})

test('the permission to manage projects reaches the person it was given to', async ({ page, secondContext }) => {
  const ann = await createAdmin('Acme')
  const bob = await createMember(ann.orgId)
  await sql`update profiles set full_name = 'Bob Ray' where id = ${bob.id}`
  await signIn(page, ann)
  const other = await secondContext.newPage()
  await signIn(other, bob)
  await goTo(page, 'People')
  await page.getByRole('row', { name: /^Bob Ray/ }).click()
  const toggle = page.getByRole('switch', { name: 'Can manage projects' })
  await toggle.click()
  await expect(toggle).toBeChecked()
  await createProject(other, 'Warehouse move')
  await expect(badge(other)).toHaveText('Synced')
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(side(other).getByRole('button', { name: 'New project' })).toHaveCount(0)
})
