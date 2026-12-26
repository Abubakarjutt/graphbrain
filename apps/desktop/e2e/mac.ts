import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, test as base, type ElectronApplication, type Page } from '@playwright/test'
import { cable, sql, STACK } from '../../client/e2e/stack'

export const FOLDER = fileURLToPath(new URL('..', import.meta.url))
export const RELEASE = 'dist/e2e'
export const APP = join(FOLDER, RELEASE, 'mac-arm64/Graphbrain.app')
export const API_PORT = 55390
const PORTS = { auth: 55391, api: 55392, sync: 55393 }
const at = (port: number) => `http://127.0.0.1:${port}`
/** Of the cables. They are built into the app. */
export const ADDRESSES = { auth: at(PORTS.auth), api: at(PORTS.api), sync: at(PORTS.sync) }

export type Mac = {
  /** Where the app keeps everything, unless `who` is given to launch. */
  profile: string
  /** `who` has a Mac of their own, with another folder. */
  launch(who?: string): Promise<{ app: ElectronApplication; page: Page }>
  unplug(): void
  plug(): void
}

/** As macOS does it. Really opening one would leave the scheme registered. */
export const openLink = (app: ElectronApplication, link: string) =>
  app.evaluate(({ app }, url) => void app.emit('open-url', { preventDefault() {} }, url), link)

export const test = base.extend<{ mac: Mac }, { sqlConnection: void }>({
  sqlConnection: [
    async ({}, use) => {
      await use()
      await sql.end()
    },
    { scope: 'worker', auto: true },
  ],
  mac: async ({}, use) => {
    const profile = await mkdtemp(join(tmpdir(), 'graphbrain-mac-'))
    const cables = await Promise.all([
      cable(STACK.supabaseUrl, PORTS.auth),
      cable(at(API_PORT), PORTS.api),
      cable(STACK.powerSyncUrl, PORTS.sync),
    ])
    const folders = new Map<string | undefined, string>([[undefined, profile]])
    const running = new Set<ElectronApplication>()
    await use({
      profile,
      async launch(who) {
        const folder = folders.get(who) ?? (await mkdtemp(join(tmpdir(), 'graphbrain-mac-')))
        folders.set(who, folder)
        const app = await _electron.launch({
          executablePath: join(APP, 'Contents/MacOS/Graphbrain'),
          // The switch keeps the real Keychain out of it: Chromium then uses a fixed key.
          args: ['--use-mock-keychain', `--user-data-dir=${folder}`],
        })
        running.add(app)
        app.on('close', () => running.delete(app))
        const page = await app.firstWindow()
        return { app, page }
      },
      unplug: () => cables.forEach((one) => one.unplug()),
      plug: () => cables.forEach((one) => one.plug()),
    })
    for (const app of running) await app.close()
    for (const one of cables) one.close()
    for (const folder of folders.values()) await rm(folder, { recursive: true, force: true })
  },
})
