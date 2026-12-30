import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test as base, type BrowserContext } from '@playwright/test'
import { site as openSite, type Site } from './site'
import { createdIds, sql, type Person } from './stack'

const run = promisify(execFile)

/** Playwright's Firefox does not start with some real home folders, see docs/superpowers/notes/stage-1-proofs.md. */
export async function homeIn(profile: string) {
  const home = join(profile, 'home')
  for (const name of ['Application Support', 'Caches']) await mkdir(join(home, 'Library', name), { recursive: true })
  return { ...process.env, HOME: home, CFFIXED_USER_HOME: home } as Record<string, string>
}

/** macOS forbids deleting the Documents folder that Firefox made inside the profile's home. */
export async function freeProfile(browserName: string, profile: string) {
  if (browserName === 'firefox' && process.platform === 'darwin') await run('chmod', ['-RN', profile])
}

/** The installed app, from the files that its service worker stored. */
export const test = base.extend<{ site: Site; device: () => Promise<BrowserContext> }, { sqlConnection: void }>({
  /** One worker can run several files, so no file may end it. */
  sqlConnection: [
    async ({}, use) => {
      await use()
      await sql.end()
    },
    { scope: 'worker', auto: true },
  ],
  site: async ({}, use) => {
    const site = await openSite()
    await use(site)
    await site.close()
  },
  /** Each has a profile of its own on disk. */
  device: async ({ playwright, browserName, site }, use) => {
    const devices: { context: BrowserContext; profile: string }[] = []
    await use(async () => {
      const profile = await mkdtemp(join(tmpdir(), 'graphbrain-profile-'))
      const context = await playwright[browserName].launchPersistentContext(profile, {
        baseURL: site.url,
        ...(browserName === 'firefox' ? { env: await homeIn(profile) } : {}),
      })
      devices.push({ context, profile })
      return context
    })
    site.plug()
    const ids = createdIds.splice(0)
    for (const { context, profile } of devices) {
      // WebKit keeps the files outside the profile, so they would pile up. The picture is of the
      // same origin and does not run the app.
      const page = await context.newPage()
      await page.goto('/icon.svg')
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
      }, ids)
      await context.close()
      await freeProfile(browserName, profile)
      await rm(profile, { recursive: true, force: true })
    }
  },
})

export async function signIn(context: BrowserContext, person: Person) {
  const page = await context.newPage()
  await page.goto('/')
  await page.getByLabel('Email').fill(person.email)
  await page.getByLabel('Password').fill(person.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('navigation').locator('.sync')).toHaveText('Synced')
  await page.evaluate(async () => void (await navigator.serviceWorker.ready))
  return page
}
