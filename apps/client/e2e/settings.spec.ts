import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'
import { addPeople, APP_URL, createAdmin, sql, type Person } from './stack'

test.use({ baseURL: APP_URL })

const badge = (page: Page) => page.getByRole('navigation', { name: 'Main' }).locator('.sync')
const side = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name })

async function signIn(page: Page, { email, password }: Person) {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
}

test('changes the company offline, and the audit log tells it after the upload', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  await sql`update profiles set full_name = 'Ann Lee' where id = ${ann.id}`
  await signIn(page, ann)
  await side(page, 'Settings').click()
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await page.getByLabel('Company name').fill('Acme Studio')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Changes are saved on this device.')).toBeVisible()
  await expect(badge(page)).toHaveText('Offline, 1 to upload')
  await page.getByRole('link', { name: 'Audit log' }).click()
  await expect(page.getByRole('grid', { name: 'Audit log' })).toBeVisible()
  await expect(page.getByText(/changed from "Acme" to "Acme Studio"/)).toHaveCount(0)

  await context.setOffline(false)
  const entry = page.getByRole('row', { name: /Company name changed from "Acme" to "Acme Studio"/ })
  await expect(entry).toContainText('Ann Lee')
  await entry.click()
  const panel = page.getByRole('complementary', { name: 'Audit entry' })
  await expect(panel.getByText('Acme Studio', { exact: true }).last()).toBeVisible()
  await page.reload()
  await expect(panel).toContainText('Ann Lee')
  expect((await sql`select name from orgs where id = ${ann.orgId}`)[0]!.name).toBe('Acme Studio')
})

test('lists what was typed when signing out offline, and shows a refusal until it is dismissed', async ({
  page,
  context,
}) => {
  const ann = await createAdmin('Acme')
  const [bob] = await addPeople(ann.orgId, [{ name: 'Bob Ray', title: 'Designer' }])
  await signIn(page, ann)
  await side(page, 'People').click()
  await page.getByRole('row', { name: 'Bob Ray' }).click()
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await page.keyboard.press('e')
  await page.getByRole('complementary').getByLabel('Title').fill('Lead designer')
  await page.keyboard.press('Enter')
  await expect(badge(page)).toHaveText('Offline, 1 to upload')
  await side(page, 'Home').click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  const question = page.getByRole('dialog', { name: 'Sign out and lose changes?' })
  await expect(question.getByRole('listitem')).toContainText('Title changed to "Lead designer"')
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(question).toHaveCount(0)

  // Meanwhile somebody takes Ann's role away.
  await sql.begin(async (tx) => {
    await tx`update memberships set role = 'admin' where id = ${bob!}`
    await tx`update memberships set role = 'member' where org_id = ${ann.orgId} and user_id = ${ann.id}`
  })
  await context.setOffline(false)
  await expect(badge(page)).toHaveText('Needs attention')
  await page.getByRole('link', { name: '1 change was not accepted' }).click()
  const item = page.getByRole('main').getByRole('listitem')
  await expect(item).toContainText('Title not changed to "Lead designer"')
  await expect(side(page, 'Settings')).toHaveCount(0) // no longer an admin
  await item.getByRole('button', { name: 'Dismiss' }).click()
  await expect(badge(page)).toHaveText('Synced')
  await expect(page.getByText('Everything is uploaded')).toBeVisible()
})

test('shows what was refused to somebody who was removed from their only company', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  const [bob] = await addPeople(ann.orgId, [{ name: 'Bob Ray', title: 'Designer', role: 'admin' }])
  await signIn(page, ann)
  await side(page, 'People').click()
  await page.getByRole('row', { name: 'Bob Ray' }).click()
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await page.keyboard.press('e')
  await page.getByRole('complementary').getByLabel('Title').fill('Lead designer')
  await page.keyboard.press('Enter')
  await expect(badge(page)).toHaveText('Offline, 1 to upload')
  await sql`update memberships set status = 'deactivated' where org_id = ${ann.orgId} and user_id = ${ann.id}`
  await context.setOffline(false)
  await expect(page.getByRole('heading', { name: 'Create your company' })).toBeVisible()
  await page.getByRole('link', { name: '1 change is not synced' }).click()
  const item = page.getByRole('main').getByRole('listitem')
  await expect(item).toContainText('Title not changed to "Lead designer"')
  await item.getByRole('button', { name: 'Dismiss' }).click()
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(item.filter({ hasText: 'Lead designer' })).toBeVisible()
  const dismissed = async () =>
    (await sql`select dismissed_at from write_rejections where user_id = ${ann.id}`).map((row) => row.dismissed_at)
  await item.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByText('Everything is uploaded')).toBeVisible()
  await expect.poll(dismissed).toEqual([expect.any(Date)])
  expect((await sql`select title from memberships where id = ${bob!}`)[0]!.title).toBe('Designer')
})
