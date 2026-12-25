import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test as base, type BrowserContext, type Page } from '@playwright/test'
import { createAdmin, createdIds, network, sql, type Person } from './stack'

type Network = Awaited<ReturnType<typeof network>>

const test = base.extend<{ net: Network; uploads: string[]; open: () => Promise<Page> }>({
  /** With a profile on disk: WebKit treats Playwright's usual one as private and gives it no OPFS. */
  context: async ({ playwright, browserName, baseURL }, use) => {
    const profile = await mkdtemp(join(tmpdir(), 'graphbrain-profile-'))
    const context = await playwright[browserName].launchPersistentContext(profile, { baseURL })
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
  net: async ({}, use) => {
    const net = await network()
    await use(net)
    net.close()
  },
  /** The clientTxId of every upload request of this browser. */
  uploads: async ({ context }, use) => {
    const uploads: string[] = []
    context.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/sync/transactions')) {
        uploads.push(request.postDataJSON().clientTxId)
      }
    })
    await use(uploads)
  },
  open: async ({ context, net }, use) => {
    await context.addInitScript((config) => void (window.testConfig = config), net.config)
    await use(async () => {
      const page = await context.newPage()
      await page.goto('/')
      return page
    })
  },
})

/** A page of the same origin that does not run the app. */
async function blankPage(context: BrowserContext) {
  const page = await context.newPage()
  await page.route('/', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/')
  return page
}

test.afterAll(() => sql.end())

const phase = (page: Page) => page.getByTestId('phase')
const sync = (page: Page) => page.getByTestId('sync')

async function signIn(page: Page, { email, password }: Person) {
  await expect(phase(page)).toHaveText('signed_out')
  await page.evaluate(([e, p]) => window.app.signIn(e!, p!), [email, password])
  await expect(phase(page)).toHaveText('open')
  await expect(sync(page)).toHaveText('synced')
}

const names = (page: Page) =>
  page.evaluate(async () =>
    (await window.app.query('select name from departments order by name')).map((row) => row.name),
  )
const add = (page: Page, person: Person, ...departments: string[]) =>
  page.evaluate(([org, list]) => window.app.addDepartments(org as string, list as string[]), [
    person.orgId,
    departments,
  ])
const onServer = async (person: Person) =>
  (await sql`select name from departments where org_id = ${person.orgId} order by name`).map(
    (row) => row.name as string,
  )
const appliedCount = async (person: Person) =>
  (await sql`select from applied_transactions where user_id = ${person.id}`).length

/** Makes the stored access token look an hour old. The refresh token stays good. */
const expireToken = (page: Page) =>
  page.evaluate(() => {
    const tokens = JSON.parse(localStorage.getItem('graphbrain.tokens')!)
    const next = { ...tokens, expiresAt: Date.now() - 1000 }
    localStorage.setItem('graphbrain.tokens', JSON.stringify(next))
  })

/** Whether any file of this origin holds the text. */
const onDisk = (context: BrowserContext, page: Page, text: string) =>
  page.evaluate(async (needle) => {
    async function search(directory: FileSystemDirectoryHandle): Promise<boolean> {
      for await (const handle of directory.values()) {
        if (handle.kind === 'directory') {
          if (await search(handle as FileSystemDirectoryHandle)) return true
        } else {
          const file = await (handle as FileSystemFileHandle).getFile()
          const content = new TextDecoder('latin1').decode(await file.arrayBuffer())
          if (content.includes(needle)) return true
        }
      }
      return false
    }
    return search(await navigator.storage.getDirectory())
  }, text)

test('works offline with an expired token, and uploads once back online', async ({
  net,
  open,
  uploads,
}) => {
  const ann = await createAdmin('Acme')
  const page = await open()
  await signIn(page, ann)
  expect(await page.evaluate(() => window.app.query('select name from orgs'))).toEqual([
    { name: 'Acme' },
  ])

  net.unplug()
  await expect(sync(page)).toHaveText('offline 0')
  await add(page, ann, 'Design', 'Research')
  await expect(sync(page)).toHaveText('offline 1')

  await expireToken(page)
  await page.reload()
  await expect(phase(page)).toHaveText('open')
  expect(await names(page)).toEqual(['Design', 'Research'])
  await add(page, ann, 'Sales')
  await expect(sync(page)).toHaveText('offline 2')
  await expect(page.getByTestId('details')).toContainText('"signInNeeded":false')
  expect(await onServer(ann)).toEqual([])

  net.plug()
  await expect(sync(page)).toHaveText('synced', { timeout: 60_000 })
  expect(await onServer(ann)).toEqual(['Design', 'Research', 'Sales'])
  expect(await names(page)).toEqual(['Design', 'Research', 'Sales'])
  expect(await appliedCount(ann)).toBe(2)
  expect(new Set(uploads).size).toBe(2)
})

test('two tabs upload each change once', async ({ net, open, uploads }) => {
  const ann = await createAdmin('Acme')
  const first = await open()
  await signIn(first, ann)
  const second = await open()
  await expect(sync(second)).toHaveText('synced')

  // Online, while they take turns, and offline, so that both have something to send at once.
  await Promise.all([add(first, ann, 'A1'), add(second, ann, 'B1')])
  await expect.poll(() => onServer(ann)).toEqual(['A1', 'B1'])
  net.unplug()
  await expect(sync(first)).toHaveText('offline 0')
  for (const n of [2, 3]) {
    await Promise.all([add(first, ann, `A${n}`), add(second, ann, `B${n}`)])
  }
  net.plug()
  const all = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']
  await expect.poll(() => onServer(ann), { timeout: 60_000 }).toEqual(all)
  for (const page of [first, second]) {
    await expect(sync(page)).toHaveText('synced', { timeout: 60_000 })
    expect(await names(page)).toEqual(all)
  }
  expect(await appliedCount(ann)).toBe(6)
  expect(uploads).toHaveLength(6)
})

test('two tabs that create the database at the same moment both work', async ({
  context,
  net,
  open,
  uploads,
}) => {
  const ann = await createAdmin('Acme')
  const page = await open()
  await signIn(page, ann)

  // Signed in, but without a file, as after the browser cleared it.
  const blank = await blankPage(context)
  await page.close()
  await expect(async () => {
    const left = await blank.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory()
      const folder = await root.getDirectoryHandle('powersync').catch(() => null)
      let found = 0
      for (const directory of folder ? [root, folder] : [root]) {
        const names: string[] = []
        for await (const name of directory.keys()) if (name.includes(id)) names.push(name)
        for (const name of names) await directory.removeEntry(name, { recursive: true })
        found += names.length
      }
      return found
    }, ann.id)
    expect(left).toBe(0) // it looked again after deleting
  }).toPass()

  const tabs = await Promise.all([open(), open()])
  for (const tab of tabs) await expect(phase(tab)).toHaveText('open')
  net.unplug()
  await Promise.all(
    tabs.flatMap((tab, t) => [1, 2, 3].map((n) => add(tab, ann, `${'AB'[t]}${n}`))),
  )
  net.plug()
  const all = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']
  await expect.poll(() => onServer(ann), { timeout: 60_000 }).toEqual(all)
  for (const tab of tabs) {
    await expect(sync(tab)).toHaveText('synced', { timeout: 60_000 })
    expect(await names(tab)).toEqual(all)
  }
  expect(await appliedCount(ann)).toBe(6)
  expect(new Set(uploads).size).toBe(6)
})

test('the next person finds nothing of the one who signed out', async ({ context, open }) => {
  const [ann, bob] = [await createAdmin('Acme'), await createAdmin('Bobs')]
  const marker = `Secret-${randomUUID()}`
  const page = await open()
  await signIn(page, ann)
  const otherTab = await open()
  await expect(phase(otherTab)).toHaveText('open')
  await add(page, ann, marker)
  await expect.poll(() => onServer(ann)).toEqual([marker])
  await expect(sync(page)).toHaveText('synced')
  expect(await onDisk(context, page, marker)).toBe(true)

  expect(await page.evaluate(() => window.app.signOut({ discardPending: false }))).toEqual({
    done: true,
    pending: 0,
  })
  await expect(phase(otherTab)).toHaveText('signed_out')
  expect(await page.evaluate(() => localStorage.length)).toBe(0)
  await expect.poll(() => onDisk(context, page, marker)).toBe(false)

  await signIn(page, bob)
  expect(await page.evaluate(() => window.app.query('select name from orgs'))).toEqual([
    { name: 'Bobs' },
  ])
  expect(await names(page)).toEqual([])
  expect(await onDisk(context, page, ann.id)).toBe(false)
})

test('signing out offline with a change waiting needs a choice', async ({ context, net, open }) => {
  const ann = await createAdmin('Acme')
  const page = await open()
  await signIn(page, ann)
  net.unplug()
  await add(page, ann, 'Typed-offline')
  expect(await page.evaluate(() => window.app.signOut({ discardPending: false }))).toEqual({
    done: false,
    pending: 1,
  })
  expect(await names(page)).toEqual(['Typed-offline'])
  expect(await page.evaluate(() => window.app.signOut({ discardPending: true }))).toEqual({
    done: true,
    pending: 1,
  })
  await expect(phase(page)).toHaveText('signed_out')
  await expect.poll(() => onDisk(context, page, 'Typed-offline')).toBe(false)
})

test('a refused change needs attention until it is dismissed', async ({ open }) => {
  const ann = await createAdmin('Acme')
  const page = await open()
  await signIn(page, ann)
  await add(page, ann, ' ') // a blank name
  await expect(sync(page)).toHaveText('attention 1')
  expect(await names(page)).toEqual([])
  const [rejection] = await page.evaluate(() =>
    window.app.query('select reason_code, payload from write_rejections'),
  )
  expect(rejection!.reason_code).toBe('invalid')
  expect(JSON.parse(rejection!.payload as string).ops[0].data.name).toBe(' ')
})

test('a damaged database is replaced and downloaded again', async ({ open }) => {
  const ann = await createAdmin('Acme')
  const marker = `Design-${randomUUID()}`
  const page = await open()
  await signIn(page, ann)
  await add(page, ann, marker)
  await expect.poll(() => onServer(ann)).toEqual([marker])
  await expect(sync(page)).toHaveText('synced')
  const context = page.context()
  await page.close()

  const other = await blankPage(context) // so that nothing holds the file
  await other.evaluate(async (userId) => {
    // In a worker: WebKit has no createWritable.
    const work = `onmessage = async ({ data }) => {
      try {
        let file
        const root = await navigator.storage.getDirectory()
        const names = []
        for await (const name of root.keys()) names.push(name)
        if (names.includes('powersync')) {
          const folder = await (await root.getDirectoryHandle('powersync')).getDirectoryHandle(data)
          file = await folder.getFileHandle('database')
        } else file = await root.getFileHandle(data)
        let handle
        for (let i = 0; !handle; i++) {
          try { handle = await file.createSyncAccessHandle() } catch (e) {
            if (i > 50) throw e
            await new Promise((r) => setTimeout(r, 100))
          }
        }
        handle.write(new Uint8Array(8192).fill(65), { at: 0 })
        handle.close()
        postMessage('done')
      } catch (e) { postMessage(String(e)) }
    }`
    const worker = new Worker(URL.createObjectURL(new Blob([work])))
    const answer = await new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data)
      worker.onerror = ({ message }) => resolve(message || 'the worker failed')
      worker.postMessage(`graphbrain-${userId}.db`)
    })
    worker.terminate()
    if (answer !== 'done') throw new Error(String(answer))
  }, ann.id)
  await other.close()

  const again = await open()
  await expect(phase(again)).toHaveText('open')
  await expect(again.getByTestId('details')).toContainText('"recovery":{"queueLost":"all"}')
  await expect(sync(again)).toHaveText('synced')
  expect(await names(again)).toEqual([marker])
  // The warning lasts, and signing out needs a choice.
  await again.reload()
  await expect(again.getByTestId('details')).toContainText('"queueLost":"all"')
  expect(await again.evaluate(() => window.app.signOut({ discardPending: false }))).toEqual({
    done: false,
    pending: 0,
    queueLost: 'all',
  })
  expect(await again.evaluate(() => window.app.signOut({ discardPending: true }))).toMatchObject({
    done: true,
  })
  expect(await onDisk(context, again, marker)).toBe(false)
  expect(await again.evaluate(() => localStorage.length)).toBe(0)
})
