import { expect, type Page } from '@playwright/test'
import { membershipOf, seedProject } from './board'
import { test } from './fixtures'
import { APP_URL, createAdmin, createMember, sql, type Person } from './stack'
import { badge } from './steps'
import { comment, description, keepVersion, loseText, panel } from './taskPanel'

test.use({ baseURL: APP_URL })

async function signIn(page: Page, { email, password }: Person) {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
}

/** Ann manages the project and Bob is on it. The first task is Bob's and has a subtask. */
async function website() {
  const ann = await createAdmin('Acme')
  const bob = await createMember(ann.orgId)
  await sql`update profiles set full_name = 'Ann Lee' where id = ${ann.id}`
  await sql`update profiles set full_name = 'Bob Ray' where id = ${bob.id}`
  const [annId, bobId] = [await membershipOf(ann), await membershipOf(bob)]
  const { tasks } = await seedProject(ann.orgId, annId, [bobId], [
    { title: 'Fix login', assignee: bobId, position: 'K' },
    { title: 'Write help', position: 'P' },
    { title: 'Test the form', parent: 0 },
  ])
  return { ann, bob, annId, bobId, tasks, path: `/c/test-${ann.orgId}/p/WEB/${tasks[0]}` }
}
const button = (page: Page, name: string | RegExp, options?: { exact?: boolean }) =>
  panel(page).getByRole('button', { name, ...options })
const lines = (page: Page) => description(page).locator('p').allTextContents()

test('two people write one description at once, one of them offline for a while', async ({ page, context, secondContext }) => {
  const { ann, bob, path } = await website()
  const other = await secondContext.newPage()
  await signIn(page, ann)
  await signIn(other, bob)
  await page.goto(path)
  await other.goto(path)
  await description(page).click()
  await page.keyboard.type('Ann starts.')
  await page.keyboard.press('Enter')
  await expect(description(other)).toContainText('Ann starts.')

  // Both at once, in different lines.
  await description(other).click()
  await other.keyboard.press('ControlOrMeta+End')
  if (process.platform === 'darwin') await other.keyboard.press('Meta+ArrowDown')
  await other.keyboard.press('Enter')
  await Promise.all([
    page.keyboard.type('Ann writes a line of her own.', { delay: 25 }),
    other.keyboard.type('Bob writes another one below.', { delay: 25 }),
  ])
  const both = ['Ann writes a line of her own.', 'Bob writes another one below.']
  for (const text of both) {
    await expect(description(page)).toContainText(text)
    await expect(description(other)).toContainText(text)
  }

  // Ann loses the network and goes on, and so does Bob.
  await context.setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(badge(page)).toContainText('Offline')
  await page.keyboard.type(' Offline.')
  await other.keyboard.type(' Online.')
  await comment(page).click()
  await page.keyboard.type('Said on the train')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(panel(page).getByText('Said on the train')).toBeVisible()
  await expect(comment(page)).toHaveText('')
  await expect(comment(page)).toBeFocused()
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))

  for (const one of [page, other]) {
    await expect(description(one)).toContainText('her own. Offline.')
    await expect(description(one)).toContainText('below. Online.')
    await expect(panel(one).getByText('Said on the train')).toBeVisible()
    await expect(badge(one)).toHaveText('Synced')
  }
  expect(await lines(page)).toEqual(await lines(other))
  await page.reload()
  await expect(description(page)).toContainText('below. Online.')
  expect(await lines(page)).toEqual(await lines(other))
  await expect(panel(page).getByText(/edited this/)).toBeVisible()
})

test('the panel works with the keyboard, and others see what it changes', async ({ page, secondContext }) => {
  const { ann, bob, path } = await website()
  const other = await secondContext.newPage()
  await signIn(page, ann)
  await signIn(other, bob)
  await page.goto(path.replace(/\/[^/]+$/, ''))
  await other.goto(path)

  const card = page.getByRole('link', { name: / Fix login\. / })
  await card.focus()
  await page.keyboard.press('Enter')
  await expect(panel(page)).toBeVisible()
  await expect(card).toBeFocused()
  // Wait for the panel's ref to be set up and the heading to be focusable
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  const title = panel(page).getByRole('textbox', { name: 'Title' })
  await expect(title).toBeFocused()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Fix the login')
  await page.keyboard.press('Enter')
  await expect(panel(other).getByRole('textbox', { name: 'Title' })).toHaveValue('Fix the login')

  await button(page, 'Due: No date').press('Enter')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await expect(button(page, 'Due: No date')).toBeFocused()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: /^Tomorrow/ }).click()
  await expect(button(other, 'Due: Tomorrow')).toBeVisible()
  await button(page, /^Priority/).click()
  await page.keyboard.type('u')
  await page.keyboard.press('Enter')
  await expect(button(other, 'Priority: Urgent')).toBeVisible()
  await expect(button(page, 'Priority: Urgent')).toBeFocused()

  await button(page, 'Add a subtask').click()
  await page.keyboard.type('Ask the bank')
  await page.keyboard.press('Enter')
  await expect(button(other, 'Ask the bank', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  // Bob is mentioned by name, by the button.
  await button(page, 'Mention somebody').last().click()
  await page.keyboard.type('bob')
  await page.keyboard.press('Enter')
  await page.keyboard.type('have a look')
  await button(page, 'Send').click()
  await expect(panel(other).locator('.talk [data-type=mention][data-me]')).toHaveText('@Bob Ray')
  await button(page, 'History').click()
  await expect(panel(page).getByText(/Ann Lee changed the priority from No priority to Urgent/)).toBeVisible()

  // Escape closes it, and focus is on the card again.
  await button(page, 'Test the form', { exact: true }).click()
  await expect(button(page, /Fix the login/)).toBeVisible()
  await button(page, /Fix the login/).click()
  await page.waitForTimeout(100)
  await title.focus()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  // Wait for the focus to return to the card
  await page.waitForTimeout(200)
  await expect(page.getByRole('link', { name: / Fix the login\. / })).toBeFocused()
})

test('files go up and come down under a safe name', async ({ page, secondContext }) => {
  const { ann, bob, path } = await website()
  await signIn(page, ann)
  await page.goto(path)
  await panel(page).getByLabel('Files to attach').setInputFiles({ name: 'plan.txt', mimeType: 'text/plain', buffer: Buffer.from('the plan') })
  await expect(panel(page).getByText('added by you')).toBeVisible()
  const other = await secondContext.newPage()
  await signIn(other, bob)
  await other.goto(path)
  await expect(panel(other).getByText('added by Ann Lee')).toBeVisible()
  const [download] = await Promise.all([other.waitForEvent('download'), button(other, 'Download plan.txt').click()])
  expect(download.suggestedFilename()).toBe('plan.txt')
  expect(await (await download.createReadStream()).toArray().then((parts) => Buffer.concat(parts).toString())).toBe('the plan')
  await expect(button(other, 'Remove plan.txt')).toHaveAttribute('aria-disabled', 'true')
})

test('an earlier version marks what is gone, and an admin purges it', async ({ page }) => {
  const { ann, annId, bobId, path, tasks } = await website()
  await signIn(page, ann)
  await page.goto(path)
  await description(page).click()
  await page.keyboard.type('This stays.')
  await page.keyboard.press('Enter')
  await page.keyboard.type('This goes.')
  await expect(badge(page)).toHaveText('Synced')
  await expect.poll(async () => (await sql`select 1 from task_updates where task_id = ${tasks[0]!}`).length).toBeGreaterThan(0)
  await expect(badge(page)).toHaveText('Synced')
  await keepVersion(tasks[0]!, [annId, bobId])
  await loseText(tasks[0]!, 'Call the bank', null, null)
  const [{ count: countBefore }] = await sql`select count(*) from task_updates where task_id = ${tasks[0]!}`
  for (let i = 0; i < 'This goes.'.length; i += 1) await page.keyboard.press('Backspace')
  await expect(badge(page)).toHaveText('Synced')
  // Wait for the deletion to be saved before reloading
  await expect.poll(async () => {
    const [{ count }] = await sql`select count(*) from task_updates where task_id = ${tasks[0]!}`
    return Number(count)
  }).toBeGreaterThan(Number(countBefore))

  await page.reload()
  await button(page, 'Earlier versions').click()
  const dialog = page.getByRole('dialog', { name: /^Description of WEB-/ })
  const text = dialog.getByRole('region', { name: 'Text of this version' })
  await expect(text.locator('.prose del')).toHaveText('This goes.')
  await expect(text.getByText('This stays.')).toBeVisible()
  await dialog.getByRole('button', { name: /^Missing text/ }).click()
  await expect(dialog.getByText('Call the bank')).toBeVisible()
  await dialog.getByRole('button', { name: 'Purge history…' }).click()
  await page.getByRole('button', { name: 'Purge history', exact: true }).click()
  await expect(dialog.getByText('No earlier versions yet')).toBeVisible()
  expect(await sql`select 1 from description_versions where task_id = ${tasks[0]!}`).toHaveLength(0)
  await page.keyboard.press('Escape')
  await expect(description(page)).toContainText('This stays.')
})
