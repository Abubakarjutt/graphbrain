import { expect, type Locator, type Page } from '@playwright/test'
import { membershipOf, seedProject } from './board'
import { test } from './fixtures'
import { addPeople, APP_URL, createAdmin, createMember, sql, type Person } from './stack'
import { badge, goTo } from './steps'

test.use({ baseURL: APP_URL })

const lane = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const card = (page: Page, title: string) => page.getByRole('link', { name: new RegExp(` ${title}\\. `) })
const titles = (page: Page, name: string) => lane(page, name).getByRole('link')

async function signIn(page: Page, { email, password }: Person) {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
}
const openProject = async (page: Page) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Website' }).click()
  await expect(lane(page, 'To do')).toBeVisible()
}

/** With the mouse, to a place inside another card or column. */
async function drag(page: Page, from: Locator, to: Locator, at: { x: number; y: number }, drop = true) {
  const start = (await from.boundingBox())!
  await page.mouse.move(start.x + 20, start.y + start.height / 2)
  await page.mouse.down()
  await page.mouse.move(start.x + 32, start.y + start.height / 2, { steps: 3 })
  const end = (await to.boundingBox())!
  await page.mouse.move(end.x + at.x, end.y + at.y, { steps: 8 })
  if (drop) await page.mouse.up()
}

test('cards are dragged and moved with the keyboard, and everybody sees it', async ({ page, secondContext }) => {
  const ann = await createAdmin('Acme')
  const bob = await createMember(ann.orgId)
  await sql`update profiles set full_name = 'Bob Ray' where id = ${bob.id}`
  const [annId, bobId] = [await membershipOf(ann), await membershipOf(bob)]
  await seedProject(ann.orgId, annId, [bobId], [
    // At the same position, as two devices make them.
    ...['One', 'Two', 'Three'].map((title) => ({ title, assignee: annId })),
    { title: 'Four', status: 1, assignee: bobId },
  ])
  await signIn(page, ann)
  await openProject(page)
  const other = await secondContext.newPage()
  await signIn(other, bob)
  await openProject(other)
  await expect(titles(page, 'To do')).toHaveCount(3)
  const before = await titles(page, 'To do').allTextContents()
  await expect(titles(other, 'To do')).toHaveText(before) // the same order everywhere

  // Below the only card of the next column. The address stays: letting go is no click.
  const url = page.url()
  await drag(page, card(page, before[0]!), lane(page, 'In progress').locator('.card'), { x: 40, y: 90 })
  await expect(titles(page, 'In progress')).toHaveText(['Four', before[0]!])
  await expect(titles(other, 'In progress')).toHaveText(['Four', before[0]!])
  expect(page.url()).toBe(url)

  // Between two at the same position there is no room, so it goes after both, everywhere.
  await drag(page, card(page, before[0]!), card(page, before[2]!), { x: 40, y: 0 })
  await expect(titles(page, 'To do')).toHaveText([before[1]!, before[2]!, before[0]!])
  await expect(titles(other, 'To do')).toHaveText([before[1]!, before[2]!, before[0]!])

  // Escape puts it back.
  await drag(page, card(page, 'Four'), lane(page, 'Done'), { x: 40, y: 80 }, false)
  await expect(page.locator('.lane-over')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.card-lifted')).toHaveCount(0)
  await expect(titles(page, 'In progress')).toHaveText(['Four'])

  await card(page, 'Four').focus()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(titles(page, 'In review')).toHaveText(['Four'])
  await expect(card(page, 'Four')).toBeFocused()
  await expect(titles(other, 'In review')).toHaveText(['Four'])

  // Bob may move his own card, and is told whose the others are.
  await drag(other, card(other, 'One'), lane(other, 'Done'), { x: 40, y: 80 })
  await expect(other.locator('.ui-toast').getByText(/^Only .+ or a project manager can change this\.$/)).toBeVisible()
  await drag(other, card(other, 'Four'), lane(other, 'Done'), { x: 40, y: 80 })
  await expect(titles(page, 'Done')).toHaveText(['Four'])
})

test('tasks made offline have no number until they are uploaded', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  await seedProject(ann.orgId, await membershipOf(ann), [], [{ title: 'Before' }])
  await signIn(page, ann)
  await openProject(page)
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await page.getByRole('button', { name: 'Add a task to In progress' }).click()
  await page.getByRole('textbox', { name: 'Title of the new task' }).fill('First')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(titles(page, 'In progress')).toHaveText(['First', 'Second'])
  await expect(lane(page, 'In progress').getByText('Not uploaded yet')).toHaveCount(2)
  await card(page, 'Second').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(titles(page, 'In progress')).toHaveText(['Second', 'First'])
  await expect(badge(page)).toHaveText(/^Offline, \d to upload$/)

  await context.setOffline(false)
  await expect(badge(page)).toHaveText('Synced')
  await expect(lane(page, 'In progress').getByText('Not uploaded yet')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /^WEB-2 First/ })).toBeVisible()
  await expect(titles(page, 'In progress')).toHaveText(['Second', 'First'])
})

test('the list, filters and My tasks', async ({ page }) => {
  const ann = await createAdmin('Acme')
  const annId = await membershipOf(ann)
  const [bobId] = await addPeople(ann.orgId, [{ name: 'Bob Ray' }])
  await seedProject(ann.orgId, annId, [bobId!], [
    { title: 'Big one', position: 'A', assignee: bobId, priority: 'high' },
    { title: 'Small part', parent: 0, assignee: annId, due: '2020-01-08' },
    { title: 'Another', position: 'B', assignee: annId, status: 3 },
    { title: 'Mine', position: 'C', assignee: annId },
  ])
  await signIn(page, ann)
  await openProject(page)
  await page.getByRole('button', { name: 'List' }).click()
  await expect(titles(page, 'To do')).toHaveText(['Big one', 'Mine'])
  await card(page, 'Big one').focus()
  await page.keyboard.press('ArrowRight')
  await expect(titles(page, 'To do')).toHaveText(['Big one', 'Small part', 'Mine'])
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await expect(titles(page, 'To do')).toHaveText(['Big one', 'Mine'])

  await page.keyboard.press('f')
  await page.getByRole('dialog', { name: 'Filter tasks' }).getByRole('checkbox', { name: 'Overdue' }).check()
  await expect(titles(page, 'To do')).toHaveText(['Big one', 'Small part'])
  await expect(page.getByText('1 of 3 tasks')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Filter, 1 on' })).toBeFocused()
  await page.getByRole('button', { name: 'Clear all' }).click()
  await expect(titles(page, 'To do')).toHaveCount(2)
  await page.reload()
  await expect(page.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true')

  await goTo(page, 'My tasks')
  await expect(titles(page, 'Overdue')).toHaveText(['Small part'])
  await expect(titles(page, 'No date')).toHaveText(['Mine'])
  await card(page, 'Mine').focus()
  await page.keyboard.press('s')
  await page.getByRole('menuitemradio', { name: 'Done' }).click()
  await expect(card(page, 'Mine')).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(card(page, 'Mine')).toBeVisible()
  await card(page, 'Small part').click()
  await expect(page).toHaveURL(/\/p\/WEB\/[0-9a-f-]{36}$/)
  await expect(card(page, 'Small part')).toHaveAttribute('aria-current', 'true')
})
