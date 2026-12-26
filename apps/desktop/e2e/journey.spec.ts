import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { fillCompany, medians, PEOPLE, timeScreens } from '../../client/e2e/perf'
import { createAdmin } from '../../client/e2e/stack'
import * as steps from '../../client/e2e/steps'
import { openLink, test } from './mac'

const { badge, goTo } = steps

// The same as apps/client/e2e/journey.spec.ts and perf.spec.ts, on two Macs.
test('two people start a company, work on it offline, and end up with the same', async ({ mac }) => {
  const [annsEmail, bobsEmail] = [steps.newEmail(), steps.newEmail()]
  const company = `Halden ${randomUUID().slice(0, 8)}`

  const first = await mac.launch()
  await first.page.getByRole('link', { name: 'Create an account' }).click()
  await steps.signUp(first.page, 'Ann Lee', annsEmail)
  await steps.createCompany(first.page, company)
  await steps.invite(first.page, bobsEmail, 'HR')

  // The email has the address of the web app. The token in it works here too.
  const token = new URL(await steps.linkTo(bobsEmail)).pathname.split('/').at(-1)!
  const { app, page: bob } = await mac.launch('Bob')
  await expect(bob.getByRole('heading', { name: 'Sign in to Graphbrain' })).toBeVisible()
  await openLink(app, `graphbrain://invite/${token}`)
  await bob.getByRole('button', { name: 'Open invitation' }).click()
  await steps.joinAs(bob, company, 'Bob Ray')
  await first.page.getByRole('button', { name: /^Active/ }).click()
  await expect(first.page.getByRole('row', { name: 'Bob Ray' })).toBeVisible()

  // Ann quits and starts the app without a network. Bob keeps it open.
  await first.app.close()
  mac.unplug()
  const { page: ann } = await mac.launch()
  for (const page of [ann, bob]) await expect(badge(page)).toHaveText('Offline')
  await steps.workOffline(ann, bob)

  mac.plug()
  await steps.expectTheSame(ann, bob, company, bobsEmail)
})

test('with 300 people, syncs within 30 seconds and opens every screen within 200 ms', async ({ mac }) => {
  const ann = await createAdmin('Acme')
  await fillCompany(ann)
  const { page } = await mac.launch()
  await page.getByLabel('Email').fill(ann.email)
  await page.getByLabel('Password').fill(ann.password)
  const start = Date.now()
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
  await goTo(page, 'People')
  await expect(page.getByRole('row')).toHaveCount(PEOPLE + 1)
  const firstSync = Date.now() - start
  const times = await timeScreens(page)
  console.log('mac', JSON.stringify({ firstSync, times }))
  expect(firstSync).toBeLessThan(30_000)
  for (const [screen, time] of Object.entries(medians(times))) expect.soft(time, screen).toBeLessThan(200)
})
