import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as base, type BrowserContext, type BrowserType } from '@playwright/test'
import { freeProfile, homeIn } from './device'
import { createdIds, sql } from './stack'

export const test = base.extend<{ secondContext: BrowserContext }, { sqlConnection: void }>({
  /** One worker can run several files, so no file may end it. */
  sqlConnection: [
    async ({}, use) => {
      await use()
      await sql.end()
    },
    { scope: 'worker', auto: true },
  ],
  context: async ({ playwright, browserName, baseURL }, use) => {
    const device = await openDevice(playwright[browserName], browserName, baseURL)
    await use(device.context)
    await device.close(createdIds.splice(0))
  },
  /** One more, of another person or the same one. */
  secondContext: async ({ playwright, browserName, baseURL }, use) => {
    const device = await openDevice(playwright[browserName], browserName, baseURL)
    await use(device.context)
    await device.close([...createdIds])
  },
})

/** With a profile on disk: WebKit treats Playwright's usual one as private and gives it no OPFS. */
async function openDevice(browser: BrowserType, browserName: string, baseURL: string | undefined) {
  const profile = await mkdtemp(join(tmpdir(), 'graphbrain-profile-'))
  const context = await browser.launchPersistentContext(profile, {
    baseURL,
    // They would answer instead of `page.route`. offline.spec.ts is about them.
    serviceWorkers: 'block',
    ...(browserName === 'firefox' ? { env: await homeIn(profile) } : {}),
  })
  return {
    context,
    /** All of these WebKit profiles share one OPFS, so the files of these people would pile up in it. */
    async close(people: string[]) {
      const page = await blankPage(context)
      for (const other of context.pages()) if (other !== page) await other.close()
      await page.evaluate(async (ids) => {
        const root = await navigator.storage.getDirectory()
        const folder = await root.getDirectoryHandle('powersync').catch(() => null)
        for (const directory of folder ? [root, folder] : [root]) {
          const names: string[] = []
          for await (const name of directory.keys()) names.push(name)
          for (const name of names.filter((one) => ids.some((id) => one.includes(id)))) {
            await directory.removeEntry(name, { recursive: true }).catch(() => {})
          }
        }
      }, people)
      await context.close()
      await freeProfile(browserName, profile)
      await rm(profile, { recursive: true, force: true })
    },
  }
}

/** A page of the same origin that does not run the app. */
export async function blankPage(context: BrowserContext) {
  const page = await context.newPage()
  await page.route('/', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/')
  return page
}
