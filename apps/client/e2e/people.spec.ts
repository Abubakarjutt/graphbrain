import { expect, type Locator, type Page } from '@playwright/test'
import { test } from './fixtures'
import { addPeople, APP_URL, createAdmin, sql, type Person } from './stack'

test.use({ baseURL: APP_URL })

const badge = (page: Page) => page.getByRole('navigation').locator('.sync')
const row = (page: Page, name: string) => page.getByRole('row', { name })
const panel = (page: Page) => page.getByRole('complementary')

async function signIn(page: Page, { email, password }: Person, path = '') {
  await page.goto('/')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
  if (path) await page.getByRole('link', { name: path }).click()
}

test('keeps edits made offline through a reload, and uploads them later', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  const [bob] = await addPeople(ann.orgId, [{ name: 'Bob Ray', title: 'Designer' }])
  await signIn(page, ann, 'Departments')
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await page.getByRole('button', { name: 'New department' }).click()
  await page.getByLabel('Name').fill('Research')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('treeitem', { name: /Research.*Not uploaded yet/ })).toBeVisible()
  await panel(page).getByLabel('Add a person').selectOption('Bob Ray')
  await panel(page).getByRole('button', { name: /^Bob Ray/ }).click()
  await expect(panel(page).getByRole('heading', { name: 'Bob Ray' })).toBeVisible()
  await page.keyboard.press('e')
  await panel(page).getByLabel('Title').fill('Lead designer')
  await page.keyboard.press('Enter')
  await expect(row(page, 'Bob Ray')).toContainText('Lead designer')
  await expect(badge(page)).toHaveText('Offline, 3 to upload')
  const now = async () =>
    (
      await sql`select m.title, d.name from memberships m
        left join department_members l on l.membership_id = m.id left join departments d on d.id = l.department_id
        where m.id = ${bob!}`
    )[0]
  expect(await now()).toEqual({ title: 'Designer', name: null })

  await context.setOffline(false)
  await expect(badge(page)).toHaveText('Synced')
  expect(await now()).toEqual({ title: 'Lead designer', name: 'Research' })
  await expect(row(page, 'Bob Ray')).not.toContainText('Not uploaded yet')
  await page.reload()
  await expect(row(page, 'Bob Ray')).toContainText('Lead designer')
})

test('shows what the server refused, and why, until it is dismissed', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  const [bob, cat] = await addPeople(ann.orgId, [{ name: 'Bob Ray' }, { name: 'Cat Moss' }])
  await signIn(page, ann, 'People')
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await row(page, 'Bob Ray').click()
  await expect(panel(page)).toBeVisible()
  await page.keyboard.press('e')
  await panel(page).getByLabel('Reports to').selectOption('Cat Moss')
  await panel(page).getByLabel('Title').fill('Designer')
  await panel(page).getByRole('button', { name: 'Save' }).click()
  await expect(row(page, 'Bob Ray')).toContainText('Cat Moss')
  // Somebody else is faster.
  await sql`update memberships set manager_membership_id = ${bob!} where id = ${cat!}`
  await context.setOffline(false)
  await expect(badge(page)).toHaveText('Needs attention')
  await expect(row(page, 'Cat Moss')).toContainText('Bob Ray')
  await expect(row(page, 'Bob Ray')).not.toContainText('Cat Moss')
  await expect(row(page, 'Bob Ray')).toContainText('Designer') // the other change was fine
  await expect(panel(page).getByText('Line manager not changed to Cat Moss.')).toBeVisible()
  await page.keyboard.press('Escape')
  await badge(page).click()
  const details = page.getByRole('dialog', { name: 'Sync status' })
  await expect(details.getByRole('listitem')).toContainText('Bob Ray')
  await expect(details.getByRole('listitem')).toContainText('Line manager not changed')
  await details.getByRole('button', { name: 'Open person' }).click()
  await panel(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(panel(page).getByText('Line manager not changed to Cat Moss.')).toHaveCount(0)
  await expect(badge(page)).toHaveText('Synced')
})

test('uploads a photo, which stays after a reload', async ({ page, context }) => {
  const ann = await createAdmin('Acme')
  await sql`update profiles set full_name = 'Ann Lee' where id = ${ann.id}`
  await signIn(page, ann)
  await page.getByRole('link', { name: 'Ann Lee' }).click()
  await expect(panel(page)).toBeVisible()
  await page.keyboard.press('e')
  const png = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 600
    canvas.height = 300
    canvas.getContext('2d')!.fillRect(0, 0, 300, 300)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.getByRole('button', { name: 'Change photo' })).toBeVisible()
  await expect(panel(page).locator('img')).toHaveJSProperty('naturalWidth', 160)
  await expect(badge(page)).toHaveText('Synced')
  const [profile] = await sql`select avatar_path from profiles where id = ${ann.id}`
  expect(profile!.avatar_path).toMatch(new RegExp(`^${ann.id}/.+\\.jpg$`))
  await page.reload()
  await expect(row(page, 'Ann Lee').locator('img')).toHaveJSProperty('naturalWidth', 160)
  const files = async () => (await sql`select name from storage.objects where name like ${`${ann.id}/%`}`).map((f) => f.name)
  await page.keyboard.press('e')
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const current = async () => (await sql`select avatar_path from profiles where id = ${ann.id}`)[0]!.avatar_path
  await expect.poll(current).not.toBe(profile!.avatar_path)
  await expect.poll(files).toEqual([await current()]) // the old file goes when the new one is in use
  await page.keyboard.press('Escape')
  await context.setOffline(true)
  await expect(badge(page)).toHaveText('Offline')
  await page.keyboard.press('e')
  await expect(page.getByRole('button', { name: 'Change photo' })).toHaveAttribute('aria-disabled', 'true')
  await context.setOffline(false) // for the clean-up
})

test('changes a role and deactivates, which comes back by sync', async ({ page }) => {
  const ann = await createAdmin('Acme')
  await addPeople(ann.orgId, [{ name: 'Bob Ray' }])
  await signIn(page, ann, 'People')
  await row(page, 'Bob Ray').click()
  await page.getByRole('button', { name: 'Change role' }).click()
  const dialog = page.locator('dialog')
  await dialog.getByLabel('Role').selectOption('HR')
  await dialog.getByRole('button', { name: 'Change role' }).click()
  await expect(row(page, 'Bob Ray')).toContainText('HR')
  await panel(page).getByRole('button', { name: 'Deactivate' }).click()
  await dialog.getByRole('button', { name: 'Deactivate' }).click()
  await expect(row(page, 'Bob Ray')).toHaveCount(0)
  await page.getByRole('button', { name: /^Deactivated/ }).click()
  await expect(row(page, 'Bob Ray')).toBeVisible()
})

test('keeps the filter at its button when that closes the panel', async ({ page }) => {
  const ann = await createAdmin('Acme')
  await addPeople(ann.orgId, [{ name: 'Bob Ray' }])
  await signIn(page, ann, 'People')
  await row(page, 'Bob Ray').click()
  await expect(panel(page)).toBeVisible()
  const right = async (what: Locator) => {
    const box = (await what.boundingBox())!
    return Math.round(box.x + box.width)
  }
  const button = page.getByRole('button', { name: /^Filter/ })
  const before = await right(button)
  await page.keyboard.press('f')
  const choices = page.getByRole('dialog', { name: 'Filter people' })
  await choices.getByRole('checkbox', { name: /^Member/ }).click()
  await expect(panel(page)).toHaveCount(0)
  const after = await right(button)
  expect(after).toBeGreaterThan(before)
  await expect.poll(() => right(choices)).toBe(after)
  await expect(row(page, 'Bob Ray')).toBeVisible()
})

test('opens each screen in under 200 ms with 300 people', async ({ page }) => {
  const ann = await createAdmin('Acme')
  const ids = await addPeople(
    ann.orgId,
    Array.from({ length: 299 }, (_, i) => ({ name: `Person ${String(i).padStart(3, '0')}`, title: `Title ${i % 40}` })),
  )
  await sql`with made as (
      insert into departments (id, org_id, name, lead_membership_id)
      select gen_random_uuid(), ${ann.orgId}, 'Department ' || n, (${ids}::uuid[])[n] from generate_series(1, 30) n returning id, org_id)
    insert into department_members (id, org_id, department_id, membership_id)
    select gen_random_uuid(), d.org_id, d.id, m.id from (select *, row_number() over () as n from made) d
    join (select id, row_number() over (order by id) as n from unnest(${ids}::uuid[]) id) m on m.n % 30 = d.n - 1`
  await signIn(page, ann)
  const time = (link: string, item: string) =>
    page.evaluate(
      async ([link, item]) => {
        const place = [...document.querySelectorAll<HTMLElement>('nav a')].find((a) => a.textContent === link)!
        const start = performance.now()
        place.click()
        while (!document.querySelector(item!)) await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        await new Promise((resolve) => setTimeout(resolve)) // painted
        return Math.round(performance.now() - start)
      },
      [link, item],
    )
  // The first may still be behind the rows arriving.
  await page.getByRole('link', { name: 'People' }).click()
  await expect(page.getByRole('row')).toHaveCount(301)
  const times: Record<string, number[]> = { People: [], Departments: [], Home: [] }
  for (let i = 0; i < 5; i += 1) {
    times.Home!.push(await time('Home', '.home'))
    times.People!.push(await time('People', '[role=grid] tbody tr:nth-child(300)'))
    times.Departments!.push(await time('Departments', '[role=treeitem]:nth-child(30)'))
  }
  console.log(JSON.stringify(times))
  for (const [screen, all] of Object.entries(times)) {
    expect(all.toSorted((a, b) => a - b)[2], screen).toBeLessThan(200)
  }
})
