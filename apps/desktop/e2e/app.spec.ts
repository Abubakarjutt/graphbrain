import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { addPeople, createAdmin, MAIL_URL, sql, type Person } from '../../client/e2e/stack'
import { test } from './mac'

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true })
const badge = (page: Page) => page.getByRole('navigation').locator('.sync')
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name })

async function signIn(page: Page, { email, password }: Person) {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(badge(page)).toHaveText('Synced')
}

/** As macOS does it. Really opening one would leave the scheme registered. */
const openLink = (app: ElectronApplication, link: string) =>
  app.evaluate(({ app }, url) => void app.emit('open-url', { preventDefault() {} }, url), link)

test('signs in, keeps the tokens encrypted, and signs out', async ({ mac }) => {
  const ann = await createAdmin('Halden Works')
  await addPeople(ann.orgId, [
    { name: 'Bob Ray', title: 'Engineer' },
    { name: 'Cleo Diaz', title: 'Designer' },
  ])
  const { app, page } = await mac.launch()
  await signIn(page, ann)
  await page.getByRole('link', { name: 'People' }).click()
  await expect(page.getByRole('row', { name: /Bob Ray/ })).toBeVisible()
  await page.screenshot({ path: 'test-results/people.png' })

  const file = join(mac.profile, 'session.bin')
  const bytes = await readFile(file, 'latin1')
  expect(bytes.startsWith('v10')).toBe(true) // how Chromium marks what it encrypted
  expect(bytes).not.toMatch(/refresh|access/)
  const stored = await page.evaluate(() => JSON.stringify(localStorage))
  expect(stored).toContain(ann.id)
  expect(stored).not.toMatch(/refresh|graphbrain\.tokens/)
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations().catch(() => [])).length)).toBe(0)
  expect(await page.evaluate(() => navigator.storage.persisted())).toBe(true)

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setBounds({ x: 60, y: 60, width: 900, height: 620 }))
  await app.close()
  const again = await mac.launch()
  await expect(badge(again.page)).toHaveText('Synced')
  const bounds = await again.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds())
  expect(bounds).toMatchObject({ width: 900, height: 620 })

  await again.page.getByRole('button', { name: 'Sign out' }).click()
  await expect(heading(again.page, 'Sign in to Graphbrain')).toBeVisible()
  await expect(access(file)).rejects.toThrow()
})

test('starts, reloads and takes changes offline, and uploads them later', async ({ mac }) => {
  const ann = await createAdmin('Halden Works')
  await addPeople(ann.orgId, [{ name: 'Bob Ray', title: 'Engineer' }])
  const first = await mac.launch()
  await signIn(first.page, ann)
  await first.app.close()

  mac.unplug()
  const { app, page } = await mac.launch()
  await expect(badge(page)).toHaveText('Offline')
  await page.getByRole('link', { name: 'People' }).click()
  await expect(page.getByRole('row', { name: /Bob Ray/ })).toBeVisible()
  for (let i = 0; i < 5; i += 1) {
    await page.reload()
    await expect(page.getByRole('row', { name: /Bob Ray/ })).toBeVisible()
  }
  await page.getByRole('link', { name: 'Departments' }).click()
  await page.getByRole('button', { name: /department/i }).first().click()
  await page.getByLabel('Name').fill('Made offline')
  await page.keyboard.press('Enter')
  await expect(badge(page)).toContainText('1')
  await page.screenshot({ path: 'test-results/offline.png' })
  await app.close()

  const last = await mac.launch()
  await expect(badge(last.page)).toContainText('1')
  await last.page.getByRole('link', { name: 'Departments' }).click()
  await expect(last.page.getByText('Made offline').first()).toBeVisible()
  mac.plug()
  await expect(badge(last.page)).toHaveText('Synced')
  const rows = await sql`select name from departments where org_id = ${ann.orgId}`
  expect(rows.map(({ name }) => name)).toContain('Made offline')
})

test('follows links only after the person agreed, and only its own', async ({ mac }) => {
  const ann = await createAdmin('Acme')
  const { app, page } = await mac.launch()
  await page.getByLabel('Email').fill(ann.email)
  await page.getByRole('button', { name: 'Email me a link instead' }).click()
  await expect(page.getByText('Open it on this Mac')).toBeVisible()
  let link = ''
  await expect(async () => {
    const found = await (await fetch(`${MAIL_URL}/api/v1/search?query=to:${ann.email}`)).json()
    const mail = await (await fetch(`${MAIL_URL}/api/v1/message/${found.messages[0].ID}`)).json()
    link = /https?:\/\/[^\s)]+/.exec(mail.Text)![0]
  }).toPass()
  const answer = await fetch(link, { redirect: 'manual' })
  const deepLink = answer.headers.get('location')!
  expect(deepLink).toMatch(/^graphbrain:\/\/auth\/callback\?code=/)

  // From somebody else: nothing in this app can finish it.
  await openLink(app, 'graphbrain://auth/callback?access_token=a&refresh_token=b')
  await openLink(app, 'graphbrain://settings')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openLink(app, 'graphbrain://auth/callback?code=0b7c2f0e-0000-4000-8000-000000000000')
  await dialog(page, 'Finish signing in?').getByRole('button', { name: 'Sign in' }).click()
  await expect(heading(page, 'This link did not work')).toBeVisible()
  expect(await page.evaluate(() => window.desktop!.getToken())).toBeNull()

  await openLink(app, deepLink)
  await expect(dialog(page, 'Finish signing in?')).toContainText(ann.email)
  await dialog(page, 'Finish signing in?').getByRole('button', { name: 'Sign in' }).click()
  await expect(heading(page, 'Home')).toBeVisible()
  await expect(badge(page)).toHaveText('Synced')

  // Signed in, a link that nobody asked for changes nothing.
  await openLink(app, 'graphbrain://auth/callback?code=0b7c2f0e-0000-4000-8000-000000000000')
  await dialog(page, 'This link did not work').getByRole('button', { name: 'OK' }).click()
  await expect(heading(page, 'Home')).toBeVisible()

  const token = 'x'.repeat(43)
  await openLink(app, `graphbrain://invite/${token}`)
  await dialog(page, 'Open this invitation?').getByRole('button', { name: 'Cancel' }).click()
  await expect(heading(page, 'Home')).toBeVisible()
  await openLink(app, `graphbrain://invite/${token}`)
  await page.getByRole('button', { name: 'Open invitation' }).click()
  await expect(heading(page, 'This invitation link is not valid')).toBeVisible()

  // One that comes while no window is open.
  const opened = app.waitForEvent('window')
  await page.close()
  await openLink(app, `graphbrain://invite/${token}`)
  const next = await opened
  await expect(dialog(next, 'Open this invitation?')).toBeVisible()
})

test('keeps the sign-in when the Keychain is denied, and says what to do', async ({ mac }) => {
  const ann = await createAdmin('Acme')
  const { app, page } = await mac.launch()
  await signIn(page, ann)
  await app.evaluate(({ safeStorage }) => {
    const refuse = () => Promise.reject(new Error('no key'))
    Object.assign(safeStorage, { encryptStringAsync: refuse, decryptStringAsync: refuse })
  })
  await page.reload()
  await expect(page.getByText(/cannot use the Keychain/)).toBeVisible()
  await expect(page.getByText(ann.email)).toBeVisible() // the data stays
  await access(join(mac.profile, 'session.bin'))
  await app.close()
  const again = await mac.launch()
  await expect(badge(again.page)).toHaveText('Synced')
})

test('asks about a link again when the page reloads before the answer', async ({ mac }) => {
  const { app, page } = await mac.launch()
  await expect(heading(page, 'Sign in to Graphbrain')).toBeVisible()
  await openLink(app, `graphbrain://invite/${'x'.repeat(43)}`)
  await expect(dialog(page, 'Open this invitation?')).toBeVisible()
  await page.reload()
  await dialog(page, 'Open this invitation?').getByRole('button', { name: 'Cancel' }).click()
  await page.reload()
  await expect(heading(page, 'Sign in to Graphbrain')).toBeVisible()
  await page.waitForTimeout(500)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('contains only its own files', async ({ mac }) => {
  const { app } = await mac.launch()
  const files = await app.evaluate(({ app }) => {
    const { readdirSync } = process.getBuiltinModule('node:fs')
    const root = app.getAppPath()
    return [root, `${root}/dist`, `${root}/dist/client`].map((folder) => readdirSync(folder).sort())
  })
  expect(files[0]).toEqual(['dist', 'package.json'])
  expect(files[1]).toEqual(['client', 'main.cjs', 'preload.cjs'])
  expect(files[2]).toContain('index.html')
  expect(files[2]).not.toContain('sw.js')
})

test('keeps the page inside the app', async ({ mac }) => {
  const { app, page } = await mac.launch()
  await expect(heading(page, 'Sign in to Graphbrain')).toBeVisible()

  const seen = await page.evaluate(async () => {
    const outcome = (promise: Promise<unknown>) => promise.then(() => 'done', () => 'refused')
    const script = document.createElement('script')
    script.textContent = 'window.injected = true'
    document.body.append(script)
    const frame = document.createElement('iframe')
    frame.src = 'https://example.com/'
    document.body.append(frame)
    return {
      bridge: Object.keys(window.desktop!).sort(),
      node: [typeof require, typeof process, typeof module],
      injected: 'injected' in window,
      // Later, because Playwright's own call may use it until it first waits.
      eval: await new Promise((resolve) =>
        setTimeout(() => {
          try {
            resolve((0, eval)('"done"'))
          } catch {
            resolve('refused')
          }
        }),
      ),
      elsewhere: await outcome(fetch('https://example.com/')),
      file: await outcome(fetch('file:///etc/passwd')),
      climbing: (await fetch('/assets/..%2f..%2f..%2fmain.cjs')).status,
      worker: await outcome(navigator.serviceWorker.register('/assets/x.js')),
      popup: window.open('https://example.com/') === null,
      notifications: await Notification.requestPermission(),
      geolocation: (await navigator.permissions.query({ name: 'geolocation' })).state,
    }
  })
  expect(seen).toEqual({
    bridge: ['clearToken', 'getToken', 'onDeepLink', 'setToken'],
    node: ['undefined', 'undefined', 'undefined'],
    injected: false,
    eval: 'refused',
    elsewhere: 'refused',
    file: 'refused',
    climbing: 404,
    worker: 'refused',
    popup: true,
    notifications: 'denied',
    geolocation: 'denied',
  })

  await page.evaluate(() => {
    location.href = 'https://example.com/'
  })
  await page.waitForTimeout(1000)
  expect(page.url()).toBe('app://graphbrain/sign-in')
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)

  // Another page, even with the same preload, gets no answer.
  const refusal = await app.evaluate(async ({ BrowserWindow, app }) => {
    const other = new BrowserWindow({
      show: false,
      webPreferences: { preload: `${app.getAppPath()}/dist/preload.cjs`, sandbox: true, contextIsolation: true },
    })
    const ask = 'window.desktop.getToken().then(() => "answered", (error) => error.message)'
    await other.loadURL('data:text/html,other')
    const foreign = await other.webContents.executeJavaScript(ask)
    await other.loadURL('app://graphbrain/icon.svg')
    const second = await other.webContents.executeJavaScript(ask)
    other.destroy()
    return [foreign, second]
  })
  for (const message of refusal) expect(message).toContain('Not allowed')

  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]!
    // Not in the types, but what Electron really uses.
    return (webContents as unknown as { getLastWebPreferences(): Record<string, unknown> }).getLastWebPreferences()
  })
  expect(preferences).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true })
})
