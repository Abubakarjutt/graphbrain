// Playwright's three engines, each with a new, empty profile. Never a person's own.
import { chromium, firefox, webkit } from '@playwright/test'
import { serve } from './serve.mjs'

const server = await serve()
const url = `http://127.0.0.1:${server.address().port}/`
const only = process.argv[2]
const runs = [
  ['chromium headless (shell)', chromium, { headless: true }],
  ['chromium headless (full)', chromium, { headless: true, channel: 'chromium' }],
  ['chromium headed', chromium, { headless: false }],
  ['firefox headless', firefox, { headless: true }],
  ['firefox headed', firefox, { headless: false }],
  ['webkit headless', webkit, { headless: true }],
  ['webkit headed', webkit, { headless: false }],
]
for (const [name, engine, options] of runs.filter(([n]) => !only || n.startsWith(only))) {
  let browser
  try {
    browser = await engine.launch({ timeout: 45_000, ...options })
    for (const grant of [false, true]) {
      const context = await browser.newContext()
      const result = {}
      if (grant) {
        await context.grantPermissions(['notifications'], { origin: url.slice(0, -1) }).catch((error) => {
          result.grant = error.message.split('\n')[0]
        })
      }
      const page = await context.newPage()
      await page.goto(url)
      result.before = await page.evaluate(() => window.alerts.state())
      if (!grant && result.before.supported) result.asked = await page.evaluate(() => window.alerts.ask())
      if (result.before.supported) result.events = await page.evaluate(() => window.alerts.show())
      console.log(`${name} ${browser.version()}, ${grant ? 'granted by the test' : 'as is'}: ${JSON.stringify(result)}`)
      await context.close()
    }
  } catch (error) {
    console.log(`${name}: ${error.message.split('\n')[0]}`)
  } finally {
    await browser?.close()
  }
}
server.close()
