import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { signIn, test } from './device'
import { addPeople, createAdmin, sql } from './stack'
import * as steps from './steps'

const { badge, personRow } = steps

/*
 * Stage 1 as a whole, in Chromium, WebKit and Firefox: sections 1 and 12 of
 * docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md. "Offline" means that the web
 * server, the API, signing in and sync are all unreachable. The Mac app does the same in
 * apps/desktop/e2e/journey.spec.ts.
 */
test('two people start a company, work on it offline, and end up with the same', async ({ site, device }) => {
  const [annsEmail, bobsEmail] = [steps.newEmail(), steps.newEmail()]
  const company = `Halden ${randomUUID().slice(0, 8)}`

  const annsDevice = await device()
  let ann = await annsDevice.newPage()
  await ann.goto('/')
  await ann.getByRole('link', { name: 'Create an account' }).click()
  await steps.signUp(ann, 'Ann Lee', annsEmail)
  await steps.createCompany(ann, company)
  await steps.remember(annsEmail)
  await steps.invite(ann, bobsEmail, 'HR')

  const bobsDevice = await device()
  const bob = await bobsDevice.newPage()
  await bob.goto(await steps.linkTo(bobsEmail))
  await steps.joinAs(bob, company, 'Bob Ray')
  await steps.remember(bobsEmail)
  await ann.getByRole('button', { name: /^Active/ }).click()
  await expect(personRow(ann, 'Bob Ray')).toBeVisible()
  await ann.evaluate(async () => void (await navigator.serviceWorker.ready))

  site.unplug()
  for (const page of [ann, bob]) await expect(badge(page)).toHaveText('Offline')
  // Ann starts the app without a network. Bob keeps it open.
  await ann.close()
  ann = await annsDevice.newPage()
  await ann.goto('/')
  await expect(badge(ann)).toHaveText('Offline')
  await steps.workOffline(ann, bob)

  site.plug()
  await steps.expectTheSame(ann, bob, company, bobsEmail)
})

test('the second of two admins who made each other their manager offline is told why not', async ({ site, device }) => {
  const ann = await createAdmin('Acme')
  const bob = await createAdmin('Elsewhere')
  await sql`update profiles set full_name = 'Ann Lee' where id = ${ann.id}`
  await sql`update profiles set full_name = 'Bob Ray' where id = ${bob.id}`
  await sql`insert into memberships (id, org_id, user_id, role) values (${randomUUID()}, ${ann.orgId}, ${bob.id}, 'admin')`
  await addPeople(ann.orgId, [{ name: 'Cat Moss' }])
  const [annsDevice, bobsDevice] = [await device(), await device()]
  const annsPage = await signIn(annsDevice, ann)
  let bobsPage = await signIn(bobsDevice, bob)
  await bobsPage.goto(`/c/test-${ann.orgId}/people`)
  await expect(personRow(bobsPage, 'Ann Lee')).toBeVisible()

  site.unplug()
  for (const page of [annsPage, bobsPage]) await expect(badge(page)).toHaveText('Offline')
  await steps.setManager(annsPage, 'Bob Ray', 'Ann Lee')
  await steps.setManager(bobsPage, 'Ann Lee', 'Bob Ray')
  for (const page of [annsPage, bobsPage]) await expect(badge(page)).toHaveText('Offline, 1 to upload')

  // Ann is back first.
  await bobsPage.close()
  site.plug()
  await expect(badge(annsPage)).toHaveText('Synced')
  bobsPage = await bobsDevice.newPage()
  await bobsPage.goto(`/c/test-${ann.orgId}/people`)
  await expect(badge(bobsPage)).toHaveText('Needs attention')
  await expect(personRow(bobsPage, 'Bob Ray')).toContainText('Ann Lee')
  await expect(personRow(bobsPage, 'Ann Lee')).toContainText('No one') // Bob's own change is gone
  await badge(bobsPage).click()
  const refused = bobsPage.getByRole('dialog', { name: 'Sync status' }).getByRole('listitem')
  await expect(refused).toContainText('Line manager not changed to Bob Ray')
  await expect(refused).toContainText('a manager above itself')
  await expect(badge(annsPage)).toHaveText('Synced')

  const managers = await sql`select p.full_name as person, m.full_name as manager from memberships p
    left join memberships m on m.id = p.manager_membership_id where p.org_id = ${ann.orgId} order by p.full_name`
  expect([...managers]).toEqual([
    { person: 'Ann Lee', manager: null },
    { person: 'Bob Ray', manager: 'Ann Lee' },
    { person: 'Cat Moss', manager: null },
  ])
  const codes = await sql`select user_id, reason_code from write_rejections where org_id = ${ann.orgId}`
  expect([...codes]).toEqual([{ user_id: bob.id, reason_code: 'cycle' }])
})
