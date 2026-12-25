// Real Chrome: install the web app through CDP, quit, then open the installed app window while offline.
// Usage: node scripts/install-chrome.mjs   (opens Chrome windows with a throwaway profile)
import { spawn, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { chromium } from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const profile = `${root}.profiles/chrome-installed`;
rmSync(profile, { recursive: true, force: true });
const origin = 'http://localhost:4173/';
const server = spawn(process.execPath, [`${root}scripts/serve.mjs`]);
process.on('exit', () => server.kill());
await new Promise((r) => server.stdout.once('data', r));
const open = () => chromium.launchPersistentContext(profile, {
  channel: 'chrome', headless: false,
  ignoreDefaultArgs: ['--disable-extensions', '--disable-default-apps', '--disable-component-extensions-with-background-pages'],
});
let ctx = await open();
let failed = false;
try {
  let page = ctx.pages()[0];
  await page.goto(origin);
  await page.waitForFunction(() => window.spike?.swReady);
  let cdp = await ctx.browser().newBrowserCDPSession().catch(() => ctx.newCDPSession(page));
  await cdp.send('PWA.install', { manifestId: origin, installUrlOrBundleUrl: origin });
  await cdp.send('PWA.changeAppUserSettings', { manifestId: origin, displayMode: 'standalone' });
  console.log('installed', await cdp.send('PWA.getOsAppState', { manifestId: origin }));
  await ctx.close();
  await new Promise((r) => { server.once('exit', r); server.kill(); });
  ctx = await open();
  page = ctx.pages()[0];
  cdp = await ctx.browser().newBrowserCDPSession().catch(() => ctx.newCDPSession(page));
  const { targetId } = await cdp.send('PWA.launch', { manifestId: origin });
  await new Promise((r) => setTimeout(r, 3000));
  const win = ctx.pages().find((p) => p.url().startsWith(origin));
  console.log('launched offline', targetId, win?.url());
  console.log('status:', await win.locator('#status').textContent(),
    'window:', await win.evaluate(() => ({
      standalone: matchMedia('(display-mode: standalone)').matches, locationbar: window.locationbar.visible, toolbar: window.toolbar.visible,
    })));
  console.log('pages', ctx.pages().map((p) => p.url()));
  await cdp.send('PWA.uninstall', { manifestId: origin });
} catch (e) { failed = true; console.log('FAIL', e.message); }
await ctx.close().catch(() => {});
process.exit(failed ? 1 : 0);
