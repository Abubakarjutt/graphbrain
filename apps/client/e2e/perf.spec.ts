import { expect } from '@playwright/test'
import { signIn, test } from './device'
import { fillCompany, medians, PEOPLE, timeScreens } from './perf'
import { createAdmin } from './stack'
import { goTo } from './steps'

// With PowerSync's node client and three such companies, first sync is in apps/server/test/scale.test.ts.
test('with 300 people, syncs within 30 seconds and opens every screen within 200 ms', async ({ device, browserName }) => {
  const ann = await createAdmin('Acme')
  await fillCompany(ann)
  const context = await device()
  const start = Date.now()
  const page = await signIn(context, ann)
  await goTo(page, 'People')
  await expect(page.getByRole('row')).toHaveCount(PEOPLE + 1)
  const firstSync = Date.now() - start
  const times = await timeScreens(page)
  console.log(browserName, JSON.stringify({ firstSync, times }))
  expect(firstSync).toBeLessThan(30_000)
  for (const [screen, time] of Object.entries(medians(times))) expect.soft(time, screen).toBeLessThan(200)
})
