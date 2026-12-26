import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test as base, type BrowserContext } from '@playwright/test'
import { createdIds, sql } from './stack'

export const test = base.extend<object, { sqlConnection: void }>({
  /** One worker can run several files, so no file may end it. */
  sqlConnection: [
    async ({}, use) => {
      await use()
      await sql.end()
    },
    { scope: 'worker', auto: true },
  ],
  /** With a profile on disk: WebKit treats Playwright's usual one as private and gives it no OPFS. */
  context: async ({ playwright, browserName, baseURL }, use) => {
    const profile = await mkdtemp(join(tmpdir(), 'graphbrain-profile-'))
    const context = await playwright[browserName].launchPersistentContext(profile, {
      baseURL,
      // They would answer instead of `page.route`. offline.spec.ts is about them.
      serviceWorkers: 'block',
    })
    await use(context)
    // All of these WebKit profiles share one OPFS, so the files would pile up in it.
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
    }, createdIds.splice(0))
    await context.close()
    await rm(profile, { recursive: true, force: true })
  },
})

/** A page of the same origin that does not run the app. */
export async function blankPage(context: BrowserContext) {
  const page = await context.newPage()
  await page.route('/', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/')
  return page
}
