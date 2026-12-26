import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { createdIds, MAIL_URL, sql } from './stack'

// What a person does on the screens, in a browser and in the Mac app.

const PASSWORD = 'correct horse battery'
export const newEmail = () => `client-${randomUUID()}@example.com`
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const panel = (page: Page) => page.getByRole('complementary')
export const badge = (page: Page) => page.getByRole('navigation').locator('.sync')
/** By how it starts: the name of a manager is in other rows too. */
export const personRow = (page: Page, person: string) => page.getByRole('row', { name: new RegExp(`^${person}`) })
/** A page of the sidebar. */
export const goTo = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click()

/** Accounts made on the screens, for the clean-up of `context`. */
export async function remember(email: string) {
  const [user] = await sql`select id from auth.users where email = ${email}`
  createdIds.push(user!.id as string)
}

/** The first link in the newest email to that address. */
export async function linkTo(email: string): Promise<string> {
  let link: string | undefined
  await expect(async () => {
    const found = await (await fetch(`${MAIL_URL}/api/v1/search?query=to:${email}`)).json()
    const mail = await (await fetch(`${MAIL_URL}/api/v1/message/${found.messages[0].ID}`)).json()
    link = /https?:\/\/[^\s)]+/.exec(mail.Text)?.[0]
    expect(link).toBeTruthy()
  }).toPass()
  return link!
}

/** From the sign-up page. */
export async function signUp(page: Page, fullName: string, email?: string) {
  await page.getByLabel('Full name').fill(fullName)
  if (email) await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.keyboard.press('Enter')
}

export async function createCompany(page: Page, name: string) {
  await expect(heading(page, 'Create your company')).toBeVisible()
  await page.getByLabel('Company name').fill(name)
  await page.getByLabel('Currency').selectOption('EUR')
  await page.getByRole('button', { name: 'Create company' }).click()
  await expect(heading(page, 'Home')).toBeVisible()
  await expect(badge(page)).toHaveText('Synced')
}

export async function invite(page: Page, email: string, role: string) {
  await goTo(page, 'People')
  await page.getByRole('button', { name: 'Invite people' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite people' })
  await dialog.getByLabel('Email addresses').fill(email)
  await dialog.getByLabel('Role').selectOption(role)
  await dialog.getByRole('button', { name: 'Send invitation' }).click()
  await expect(page.getByRole('row', { name: email })).toContainText('7 days left')
}

/** For somebody without an account who opened the link. */
export async function joinAs(page: Page, company: string, fullName: string) {
  await expect(heading(page, `Join ${company}`)).toBeVisible()
  await page.getByRole('link', { name: 'Create an account' }).click()
  await signUp(page, fullName)
  await page.getByRole('button', { name: `Join ${company}` }).click()
  await expect(heading(page, 'Home')).toBeVisible()
  await expect(badge(page)).toHaveText('Synced')
}

export async function addDepartment(page: Page, name: string, { inside, people = [] }: { inside?: string; people?: string[] } = {}) {
  await goTo(page, 'Departments')
  await page.getByRole('button', { name: 'New department' }).click()
  const dialog = page.getByRole('dialog', { name: 'New department' })
  await dialog.getByLabel('Name').fill(name)
  if (inside) await dialog.getByLabel('Inside').selectOption({ label: inside })
  await dialog.getByRole('button', { name: 'Create department' }).click()
  await expect(panel(page).getByRole('heading', { name, exact: true })).toBeVisible()
  for (const person of people) {
    await panel(page).getByLabel('Add a person').selectOption(person)
    await expect(panel(page).getByRole('button', { name: new RegExp(`^${person}`) })).toBeVisible()
  }
}

export async function setManager(page: Page, person: string, manager: string) {
  await goTo(page, 'People')
  await personRow(page, person).click()
  await panel(page).getByRole('button', { name: 'Edit' }).click()
  await panel(page).getByLabel('Reports to').selectOption(manager)
  await panel(page).getByRole('button', { name: 'Save' }).click()
  await expect(personRow(page, person)).toContainText(manager)
}

/** What the lists of people and departments say. The same for everybody, once all is synced. */
export async function shown(page: Page) {
  await goTo(page, 'People')
  // Except that each person has "You" at their own name.
  const people = (await page.getByRole('row').allInnerTexts()).map((text) => text.replace('\nYou\n', '\n'))
  await goTo(page, 'Departments')
  await expect(page.getByRole('treeitem').first()).toBeVisible()
  const departments = await page.getByRole('treeitem').allInnerTexts()
  return { people, departments }
}

/** Both change the company while neither has a network. */
export async function workOffline(ann: Page, bob: Page) {
  await addDepartment(ann, 'Studio')
  await addDepartment(ann, 'Research', { inside: 'Studio', people: ['Ann Lee', 'Bob Ray'] })
  await setManager(ann, 'Bob Ray', 'Ann Lee')
  await addDepartment(bob, 'Finance', { people: ['Bob Ray'] })
  await expect(badge(ann)).toHaveText('Offline, 5 to upload')
  await expect(badge(bob)).toHaveText('Offline, 2 to upload')
  expect((await shown(ann)).departments).toHaveLength(2)
  expect((await shown(bob)).departments).toHaveLength(1)
}

/** After `workOffline`, once both are online again. */
export async function expectTheSame(ann: Page, bob: Page, company: string, bobsEmail: string) {
  for (const page of [ann, bob]) {
    await expect(badge(page)).toHaveText('Synced')
    await goTo(page, 'Departments')
    await expect(page.getByRole('treeitem')).toHaveCount(3)
    await goTo(page, 'People')
    await expect(personRow(page, 'Bob Ray')).toContainText('Ann Lee')
  }
  const seen = await shown(ann)
  expect(await shown(bob)).toEqual(seen)
  expect(seen.departments.map((text) => text.split('\n')[0])).toEqual(['Finance', 'Studio', 'Research'])

  // Neither of them did anything that the other could have undone, and the server has it too.
  const stored = await sql`select d.name, p.name as inside,
      array(select m.full_name from department_members l join memberships m on m.id = l.membership_id
        where l.department_id = d.id order by m.full_name) as people
    from departments d left join departments p on p.id = d.parent_id
    join orgs o on o.id = d.org_id where o.name = ${company} order by d.name`
  expect([...stored]).toEqual([
    { name: 'Finance', inside: null, people: ['Bob Ray'] },
    { name: 'Research', inside: 'Studio', people: ['Ann Lee', 'Bob Ray'] },
    { name: 'Studio', inside: null, people: [] },
  ])

  // What both did is in the audit log, under their names.
  await goTo(ann, 'Settings')
  await ann.getByRole('link', { name: 'Audit log' }).click()
  const log = ann.getByRole('grid', { name: 'Audit log' })
  for (const entry of [
    `${bobsEmail} Invited as HR Ann Lee`,
    'Bob Ray Joined as HR Bob Ray',
    'Research Department created Ann Lee',
    'Bob Ray Line manager set to "Ann Lee" Ann Lee',
    'Finance Department created Bob Ray',
  ]) {
    await expect(log.getByRole('row', { name: entry })).toBeVisible()
  }
  await expect(bob.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' })).toHaveCount(0)
}
