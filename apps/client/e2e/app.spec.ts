import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import { test } from './fixtures'
import { APP_API_PORT, APP_URL, createAdmin, createdIds, MAIL_URL, sql, STACK } from './stack'

test.use({ baseURL: APP_URL })

const PASSWORD = 'correct horse battery'
const newEmail = () => `client-${randomUUID()}@example.com`
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const badge = (page: Page) => page.getByRole('navigation').locator('.sync')

/** Accounts made on the screens, for the clean-up of `context`. */
async function remember(email: string) {
  const [user] = await sql`select id from auth.users where email = ${email}`
  createdIds.push(user!.id as string)
}

/** The first link in the newest email to that address. */
async function linkTo(email: string): Promise<string> {
  let link: string | undefined
  await expect(async () => {
    const found = await (await fetch(`${MAIL_URL}/api/v1/search?query=to:${email}`)).json()
    const mail = await (await fetch(`${MAIL_URL}/api/v1/message/${found.messages[0].ID}`)).json()
    link = /https?:\/\/[^\s)]+/.exec(mail.Text)?.[0]
    expect(link).toBeTruthy()
  }).toPass()
  return link!
}

async function signIn(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

test('signs up, creates a company, and invites somebody who joins it', async ({ page, browserName }) => {
  const [ann, bob] = [newEmail(), newEmail()]
  const name = `Halden ${randomUUID().slice(0, 8)}`
  await page.goto('/')
  await page.getByRole('link', { name: 'Create an account' }).click()
  await page.getByLabel('Full name').fill('Ann Lee')
  await page.getByLabel('Email').fill(ann)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Create your company')).toBeVisible()
  await remember(ann)
  await page.getByLabel('Company name').fill(name)
  await page.getByLabel('Currency').selectOption('EUR')
  await page.getByRole('button', { name: 'Create company' }).click()
  await expect(heading(page, 'Home')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/c/${name.toLowerCase().replace(' ', '-')}$`))
  await expect(badge(page)).toHaveText('Synced')

  // The screen for inviting is Task 14's.
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem('graphbrain.tokens')!).access)
  const [org] = await sql`select id from orgs where name = ${name}`
  const invited = await fetch(`http://127.0.0.1:${APP_API_PORT}/orgs/${org!.id}/invitations`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email: bob, role: 'member' }),
  })
  expect(invited.status).toBe(201)
  await expect(page.getByText(bob)).toBeVisible()
  const link = await linkTo(bob)

  // Ann opens it by mistake, and then hands the device over.
  await page.goto(link)
  await expect(heading(page, 'This invitation is for someone else')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(page, `Join ${name}`)).toBeVisible()
  await page.getByRole('link', { name: 'Create an account' }).click()
  await page.getByLabel('Full name').fill('Bob Ray')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: `Join ${name}` }).click()
  await expect(heading(page, 'Home')).toBeVisible()
  await remember(bob)
  await expect(page.getByText('Member', { exact: true })).toBeVisible()

  await page.keyboard.press(browserName === 'webkit' ? 'Meta+k' : 'Control+k')
  await page.keyboard.type('ann l')
  await expect(page.getByRole('option', { name: 'Ann Lee' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Ann Lee')).toBeVisible()

  await page.goto(link)
  await expect(heading(page, 'This invitation was already used')).toBeVisible()
})

test('signs in with a link by email, once', async ({ page }) => {
  const ann = await createAdmin('Acme')
  await page.goto('/')
  await page.getByLabel('Email').fill(ann.email)
  await page.getByRole('button', { name: 'Email me a link instead' }).click()
  await expect(heading(page, 'Check your email')).toBeVisible()
  const link = await linkTo(ann.email)
  await page.goto(link)
  await expect(heading(page, 'Home')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(page, 'Sign in to Graphbrain')).toBeVisible()
  await page.goto(link)
  await expect(page.getByText(/expired or was already used/)).toBeVisible()
})

test('says that it is offline, and keeps showing the data', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  await page.goto('/')
  await signIn(page, ann.email, ann.password)
  await expect(badge(page)).toHaveText('Synced')
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await expect(page.getByText(/You're offline. Keep working/)).toBeVisible()
  await expect(page.getByText(ann.email)).toBeVisible()
  await context.setOffline(false)
  await expect(badge(page)).toHaveText('Synced')
})

test('hides the data after 14 days without contact, and brings the queue back', async ({ page }) => {
  const ann = await createAdmin('Acme')
  await page.goto('/')
  await signIn(page, ann.email, ann.password)
  await expect(badge(page)).toHaveText('Synced')
  await page.evaluate(() => {
    const account = JSON.parse(localStorage.getItem('graphbrain.account')!)
    account.lastContactAt -= 14 * 24 * 60 * 60 * 1000 + 60_000
    localStorage.setItem('graphbrain.account', JSON.stringify(account))
  })
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await page.reload()
  await expect(heading(page, 'Sign in to continue')).toBeVisible()
  await expect(page.getByText('Acme')).toHaveCount(0)
  expect(requests.filter((url) => url.startsWith(STACK.supabaseUrl) || url.startsWith(STACK.powerSyncUrl))).toEqual([])
  await page.getByLabel('Password').fill(ann.password)
  await page.keyboard.press('Enter')
  await expect(heading(page, 'Home')).toBeVisible()
  await expect(badge(page)).toHaveText('Synced')
})

test('keeps the theme that was chosen, in all tabs', async ({ page, context }) => {
  const theme = (of: Page) => of.locator('html').getAttribute('data-theme')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  expect(await theme(page)).toBe('dark')
  const other = await context.newPage()
  await other.goto('/')
  await page.getByRole('button', { name: 'Switch to light theme' }).click()
  await expect.poll(() => theme(other)).toBe('light')
  await page.reload()
  await expect.poll(() => theme(page)).toBe('light')
})
