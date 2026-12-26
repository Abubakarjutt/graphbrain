// Drives the packaged test build: the page's web API, and Electron's own, which says why it fails.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from '@playwright/test'

const APP = fileURLToPath(new URL('stage/release/mac-arm64/GraphbrainAlertsProof.app', import.meta.url))
const profile = await mkdtemp(join(tmpdir(), 'graphbrain-alerts-'))
const app = await _electron.launch({
  executablePath: join(APP, 'Contents/MacOS/GraphbrainAlertsProof'),
  args: ['--use-mock-keychain', `--user-data-dir=${profile}`],
})
try {
  const page = await app.firstWindow()
  console.log('pid', app.process().pid)
  console.log('page', page.url(), JSON.stringify(await page.evaluate(() => window.alerts.state())))
  console.log('requestPermission', await page.evaluate(() => window.alerts.ask()))
  console.log('web events', JSON.stringify(await page.evaluate(() => window.alerts.show())))
  const main = await app.evaluate(async ({ Notification }) => {
    const events = []
    const alert = new Notification({ title: 'Graphbrain proof (main)', body: 'from the main process' })
    alert.on('show', () => events.push('show'))
    alert.on('failed', (_, error) => events.push(`failed: ${error}`))
    alert.show()
    await new Promise((done) => setTimeout(done, 15000))
    const history = await Notification.getHistory?.()
    return { supported: Notification.isSupported(), events, inNotificationCenter: history?.map((one) => one.title) }
  })
  console.log('main process', JSON.stringify(main))
  console.log('web again', JSON.stringify(await page.evaluate(() => window.alerts.show())))
} finally {
  await app.close()
  await rm(profile, { recursive: true, force: true })
}
