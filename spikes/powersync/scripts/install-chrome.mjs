// Real Chrome: install the web app, quit Chrome, then use the installed app's own window offline.
// Opens Chrome windows with a throwaway profile. Exits non-zero if any check fails.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { checker, cleanUp, driver, freshUser, goOffline, goOnline, origin, psql, root, until } from './lib.mjs';

const tag = 'chrome-installed';
const run = randomUUID().slice(0, 8);
const profile = `${root}.profiles/${tag}`;
const appUrl = `${origin}/`;
const RELOADS = 10;
rmSync(profile, { recursive: true, force: true });
mkdirSync(`${root}results`, { recursive: true });

const results = { platform: tag, version: null, cases: {} };
const check = checker(tag, results.cases);
let ctx, page, cdp;
const { call, ready, has, pendingIs, mustBeOffline } = driver(() => page);

async function openChrome() {
  ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false });
  results.version = `chrome ${ctx.browser()?.version() ?? ''}`.trim();
  cdp = await ctx.browser().newBrowserCDPSession();
}
/** Opens the installed app's window, not a tab. */
async function openInstalled() {
  await openChrome();
  await cdp.send('PWA.launch', { manifestId: appUrl });
  page = await until('installed window', () => ctx.pages().find((p) => p.url().startsWith(appUrl)), 15_000);
  await ready();
  if (!(await page.evaluate(() => matchMedia('(display-mode: standalone)').matches))) throw new Error('not a standalone window');
}

let installed = false;
try {
  await goOnline({ web: true });
  const { email, password, owner } = await freshUser(run);

  await check('online: sign in, first sync, install', async () => {
    await openChrome();
    page = ctx.pages()[0];
    await page.goto(appUrl);
    await ready();
    await until('service worker', () => page.evaluate(() => window.spike.swReady === true));
    await call('signIn', email, password);
    await until('seed row', async () => (await has(`${run}-seed`), true));
    await cdp.send('PWA.install', { manifestId: appUrl, installUrlOrBundleUrl: appUrl });
    installed = true;
    await cdp.send('PWA.changeAppUserSettings', { manifestId: appUrl, displayMode: 'standalone' });
  });
  if (!installed) throw new Error('not installed, so nothing below would mean anything');

  await goOffline();
  await check('offline: write a row, quit Chrome', async () => {
    await mustBeOffline();
    await call('add', `${run}-offline-1`);
    await has(`${run}-offline-1`);
    await ctx.close();
  });
  await check('offline: installed window opens standalone with the rows', async () => {
    await openInstalled();
    await mustBeOffline();
    await has(`${run}-seed`, `${run}-offline-1`);
    await pendingIs(1);
  });
  await check(`offline: write in the installed window, then reload ${RELOADS} times`, async () => {
    await call('add', `${run}-offline-2`);
    for (let i = 0; i < RELOADS; i++) {
      await page.reload();
      await ready();
      await has(`${run}-seed`, `${run}-offline-1`, `${run}-offline-2`);
    }
    await pendingIs(2);
  });
  await check('offline: quit and reopen the installed window', async () => {
    await ctx.close();
    await openInstalled();
    await has(`${run}-seed`, `${run}-offline-1`, `${run}-offline-2`);
    await pendingIs(2);
  });

  await goOnline({ web: true });
  await check('reconnect: rows reach Postgres, and a Postgres row reaches the installed window', async () => {
    await until('rows in Postgres', () =>
      psql(`select count(*) from public.spike_items where owner_id = '${owner}' and body like '${run}-offline-%'`) === '2');
    await until('upload queue empty', async () => (await call('pending')) === 0);
    psql(`insert into public.spike_items values (gen_random_uuid(), '${owner}', '${run}-from-postgres')`);
    await until('row in app', async () => (await has(`${run}-from-postgres`), true));
  });
} catch (e) {
  results.cases['harness'] = { pass: false, error: String(e.message ?? e) };
  console.log(`FAIL ${tag}: harness: ${e.stack ?? e}`);
} finally {
  // Also removes the app Chrome added to ~/Applications.
  if (installed) await cdp.send('PWA.uninstall', { manifestId: appUrl }).catch((e) => console.log(`uninstall: ${e.message}`));
  await ctx?.close().catch(() => {});
  await cleanUp();
}
results.ok = Object.values(results.cases).every((c) => c.pass);
writeFileSync(`${root}results/${tag}.json`, JSON.stringify(results, null, 2) + '\n');
console.log(`${results.ok ? 'PASSED' : 'FAILED'} ${tag} ${results.version}`);
process.exit(results.ok ? 0 : 1);
