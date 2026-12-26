import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test as base, type BrowserContext, type Page } from '@playwright/test'
import { site as openSite, type Site } from './site'
import { createAdmin, createdIds, createMember, sql, type Person } from './stack'

const run = promisify(execFile)

/** Playwright's Firefox does not start with some real home folders, see docs/superpowers/notes/stage-1-proofs.md. */
async function homeIn(profile: string) {
  const home = join(profile, 'home')
  for (const name of ['Application Support', 'Caches']) await mkdir(join(home, 'Library', name), { recursive: true })
  return { ...process.env, HOME: home, CFFIXED_USER_HOME: home } as Record<string, string>
}

/** The installed app, from the files that its service worker stored. */
const test = base.extend<{ site: Site; device: () => Promise<BrowserContext> }>({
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
      // macOS forbids deleting the Documents folder that it made in a home folder.
      if (browserName === 'firefox' && process.platform === 'darwin') await run('chmod', ['-RN', profile])
      await rm(profile, { recursive: true, force: true })
    }
  },
})
test.afterAll(() => sql.end())

const badge = (page: Page) => page.getByRole('navigation').locator('.sync')
const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const release = (page: Page) => page.locator('html').getAttribute('data-release')
const updateButton = (page: Page) => page.getByRole('button', { name: 'Reload to update' })

async function signIn(context: BrowserContext, person: Person) {
  const page = await context.newPage()
  await page.goto('/')
  await page.getByLabel('Email').fill(person.email)
  await page.getByLabel('Password').fill(person.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
  await page.evaluate(async () => void (await navigator.serviceWorker.ready))
  return page
}

async function companyWith(department: string) {
  const ann = await createAdmin('Acme')
  const id = randomUUID()
  await sql`insert into departments (id, org_id, name) values (${id}, ${ann.orgId}, ${department})`
  return { ann, id, path: `/c/test-${ann.orgId}/departments/${id}` }
}

async function rename(page: Page, to: string) {
  const panel = page.getByRole('complementary')
  await panel.getByRole('button', { name: 'Edit' }).click()
  await panel.getByLabel('Name').fill(to)
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(heading(page, to)).toBeVisible()
}

/** What browsers do now and then by themselves. */
const lookForUpdate = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    await registration!.update().catch(() => {})
  })

test('starts offline, and what changes there reaches a second device', async ({ site, device }) => {
  const { ann, path } = await companyWith('Design')
  const bob = await createMember(ann.orgId)
  const context = await device()
  const page = await signIn(context, ann)

  site.unplug()
  await expect(fetch(site.url)).rejects.toThrow()
  await page.reload()
  await expect(heading(page, 'Home')).toBeVisible()
  await expect(badge(page)).toHaveText('Offline')
  await page.goto(path)
  await rename(page, 'Product design')
  await expect(badge(page)).toHaveText('Offline, 1 to upload')
  await page.close()
  const again = await context.newPage()
  await again.goto('/')
  await expect(badge(again)).toHaveText('Offline, 1 to upload')

  site.plug()
  const other = await signIn(await device(), bob)
  await other.goto(path)
  await expect(heading(other, 'Product design')).toBeVisible()
  await expect(badge(again)).toHaveText('Synced')
})

test('stores the files of the app and nothing else', async ({ site, device }) => {
  const { ann, path } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await page.goto(`${path}?secret=1`)
  await expect(heading(page, 'Design')).toBeVisible()
  const answer = () => page.evaluate(async () => (await fetch('/api/me')).json())
  expect([await answer(), await answer()]).toEqual([{ secret: 'of one person' }, { secret: 'of one person' }])
  expect(site.requests.filter((one) => one === '/api/me')).toHaveLength(2)
  const stored = await page.evaluate(async () => {
    const urls: string[] = []
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys()) urls.push(url)
    }
    return urls
  })
  const paths = stored.map((url) => url.replace(site.url, ''))
  expect(paths.filter((one) => !/^\/(assets\/[\w-]+\.(js|css|wasm)|[\w-]+\.(png|svg|webmanifest))?$/.test(one))).toEqual([])
  expect(paths.filter((one) => one.endsWith('.wasm'))).not.toEqual([])
  expect(paths).toContain('/')
})

test('syncs also after many page loads', async ({ device }) => {
  const { ann, id, path } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  // Browsers open six connections to a server. Streams that outlive their page use them up.
  for (let n = 0; n < 7; n += 1) {
    await page.goto(path)
    await expect(badge(page)).toHaveText('Synced')
  }
  await rename(page, 'Research')
  await expect.poll(async () => (await sql`select name from departments where id = ${id}`)[0]!.name).toBe('Research')
  await expect(badge(page)).toHaveText('Synced')
})

test('a new version waits for a reload, and keeps what is not uploaded', async ({ site, device }) => {
  const { ann, id, path } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await page.goto(path)
  site.unplugServices()
  await rename(page, 'Research')
  await expect(badge(page)).toHaveText('Offline, 1 to upload')

  await site.publish('two')
  await lookForUpdate(page)
  await expect(page.getByText('A new version of Graphbrain is ready.')).toBeVisible()
  expect(await release(page)).toBe('one')
  await updateButton(page).click()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(heading(page, 'Research')).toBeVisible()
  await expect(badge(page)).toHaveText('Offline, 1 to upload')
  await expect(updateButton(page)).toHaveCount(0)

  site.plug()
  await expect(badge(page)).toHaveText('Synced')
  expect((await sql`select name from departments where id = ${id}`)[0]!.name).toBe('Research')
})

test('a plain reload also gets a version that waits, with the address as it was', async ({ site, device }) => {
  const { ann, path } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await site.publish('two')
  await lookForUpdate(page)
  await expect(updateButton(page)).toBeVisible()
  await page.goto(`${path}?from=mail#part`)
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(heading(page, 'Design')).toBeVisible()
  expect(page.url()).toBe(`${site.url}${path}?from=mail#part`)
})

test('all tabs update together, and not while somebody types in one', async ({ site, device }) => {
  const { ann, id, path } = await companyWith('Design')
  const context = await device()
  const typing = await signIn(context, ann)
  await typing.goto(path)
  const panel = typing.getByRole('complementary')
  await panel.getByRole('button', { name: 'Edit' }).click()
  await panel.getByLabel('Name').fill('Half a na')

  const other = await context.newPage()
  await other.goto('/')
  await expect(badge(other)).toHaveText('Synced')
  await site.publish('two')
  await lookForUpdate(other)
  await updateButton(other).click()
  await expect(other.getByText(/Another Graphbrain tab has something open/)).toBeVisible()
  await other.reload()
  await expect(updateButton(other)).toBeVisible()
  expect([await release(other), await release(typing)]).toEqual(['one', 'one'])

  await expect(panel.getByLabel('Name')).toHaveValue('Half a na')
  await panel.getByLabel('Name').fill('Half a name')
  await panel.getByRole('button', { name: 'Save' }).click()
  await expect(heading(typing, 'Half a name')).toBeVisible()
  await updateButton(other).click()
  for (const page of [other, typing]) {
    await expect.poll(() => release(page).catch(() => null)).toBe('two')
    await expect(badge(page)).toHaveText('Synced')
  }
  await expect(heading(typing, 'Half a name')).toBeVisible()
  expect((await sql`select name from departments where id = ${id}`)[0]!.name).toBe('Half a name')
})

test('a tab that was not asked keeps the files of its version', async ({ site, device }) => {
  const { ann } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  const old = await page.evaluate(() => document.querySelector<HTMLScriptElement>('script[src]')!.src)
  await site.publish('two')
  await lookForUpdate(page)
  await updateButton(page).click()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  expect((await fetch(old)).status).toBe(404)
  expect(await page.evaluate(async (url) => (await fetch(url)).status, old)).toBe(200)
})

test('a version that is not complete on the server is not used', async ({ site, device }) => {
  const { ann } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await site.publish('two')
  site.missing.add('/icon-512.png')
  site.requests.length = 0
  await lookForUpdate(page)
  await expect.poll(() => site.requests.includes('/icon-512.png')).toBe(true)
  await page.reload()
  site.unplug()
  await page.reload()
  await expect(heading(page, 'Home')).toBeVisible()
  expect(await release(page)).toBe('one')
})

test('a version that throws while it loads is replaced by the next one', async ({ site, device }) => {
  const { ann } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await site.publish('two', { throws: true })
  await lookForUpdate(page)
  await updateButton(page).click()
  await expect(page.getByText('Graphbrain could not start.')).toBeVisible()
  expect(await release(page)).toBe('two')
  await page.evaluate(async () => void (await navigator.serviceWorker.ready))
  await site.publish('three')
  await lookForUpdate(page).catch(() => {}) // it reloads the page
  await expect.poll(() => release(page).catch(() => null)).toBe('three')
  await expect(badge(page)).toHaveText('Synced')
})

test('the emergency service worker gets everybody to the web server', async ({ site, device }) => {
  const { ann } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await site.publish('two')
  await site.publishEmergencyWorker()
  await lookForUpdate(page).catch(() => {}) // it reloads the page
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(badge(page)).toHaveText('Synced')
  await expect.poll(() => page.evaluate(() => caches.keys()).catch(() => null)).toEqual([])
})

test('a client that is too old gets a version that cannot be stored from the web server', async ({ site, device }) => {
  const { ann, id, path } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  await page.goto(path)
  await expect(badge(page)).toHaveText('Synced')
  site.tooOld = true
  await rename(page, 'Research')
  await expect(page.getByText(/too old to sync/)).toBeVisible()
  await updateButton(page).click()
  await expect(page.getByText(/no newer version yet/)).toBeVisible()

  await site.publish('two')
  site.missing.add('/icon-512.png')
  site.unplug()
  await updateButton(page).click()
  await expect(page.getByText(/could not be loaded/)).toBeVisible()
  expect(await release(page)).toBe('one')

  site.plug()
  site.tooOld = false
  await updateButton(page).click()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(badge(page)).toHaveText('Synced')
  expect((await sql`select name from departments where id = ${id}`)[0]!.name).toBe('Research')
})

test('gets past a wrong file that the browser kept', async ({ site, device }) => {
  const { ann } = await companyWith('Design')
  const page = await signIn(await device(), ann)
  const before = await site.assets()
  await site.publish('two')
  for (const asset of await site.assets()) {
    // Those with encryption are not stored.
    if (!before.includes(asset) && !asset.includes('/mc-wa-sqlite')) site.wrong.add(asset)
  }
  expect(site.wrong.size).toBeGreaterThan(0)
  await lookForUpdate(page)
  await expect.poll(() => [...site.wrong].every((one) => site.requests.includes(one))).toBe(true)
  // The version that failed leaves nothing behind.
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length)).toBe(1)
  await expect(updateButton(page)).toHaveCount(0)
  site.wrong.clear()
  await lookForUpdate(page)
  await updateButton(page).click()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(badge(page)).toHaveText('Synced')
})

test('a tab that loaded the old page under the new version follows', async ({ site, device }) => {
  const { ann } = await companyWith('Design')
  const context = await device()
  const page = await signIn(context, ann)
  const old = await page.evaluate(async () => (await fetch('/')).text())
  await site.publish('two')
  await lookForUpdate(page)
  await updateButton(page).click()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(badge(page)).toHaveText('Synced')

  // As if the page had been read just before the change: the next one that loads gets the old page.
  const put = (html: string) =>
    page.evaluate(async (html) => {
      const cache = await caches.open((await caches.keys()).at(-1)!)
      const good = await (await cache.match('/'))!.text()
      await cache.put('/', new Response(html, { headers: { 'content-type': 'text/html' } }))
      return good
    }, html)
  const good = await put(old)
  const late = await context.newPage()
  const releases: (string | null)[] = []
  late.on('domcontentloaded', () => void release(late).then((one) => releases.push(one), () => {}))
  await late.goto('/', { waitUntil: 'commit' })
  await put(good)
  await expect.poll(() => release(late).catch(() => null)).toBe('two')
  await expect(badge(late)).toHaveText('Synced')
  expect(releases[0]).toBe('one')
})

test('a first visit during a release ends on the new version', async ({ site, device }) => {
  const letGo = site.holdWorker()
  const page = await (await device()).newPage()
  await page.goto('/')
  await expect.poll(() => site.requests.includes('/sw.js')).toBe(true)
  expect(await release(page)).toBe('one')
  await site.publish('two')
  letGo()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(page.getByLabel('Email')).toBeVisible()
})

test('a tab without a service worker follows when another tab gets a newer one', async ({ site, device }) => {
  const { ann, path } = await companyWith('Design')
  const context = await device()
  const page = await signIn(context, ann)
  await page.goto(path)
  await expect(badge(page)).toHaveText('Synced')
  site.tooOld = true
  await rename(page, 'Research')
  await expect(page.getByText(/too old to sync/)).toBeVisible()
  await site.publish('two')
  site.missing.add('/icon-512.png')
  site.tooOld = false
  await updateButton(page).click()
  await expect.poll(() => release(page).catch(() => null)).toBe('two')
  await expect(badge(page)).toHaveText('Synced')
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull()

  site.missing.clear()
  await site.publish('three')
  const other = await context.newPage()
  await other.goto(path)
  await expect.poll(() => release(page).catch(() => null)).toBe('three')
  await expect(badge(page)).toHaveText('Synced')
  await expect(badge(other)).toHaveText('Synced')
  expect(await release(other)).toBe('three')
})
