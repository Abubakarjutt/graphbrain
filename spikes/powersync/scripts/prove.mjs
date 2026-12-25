// Usage: node scripts/prove.mjs <electron|chromium|chrome|firefox|webkit> [vfs|default]
//   default: open the page with no ?vfs=, as an installed app does, and let the app choose.
//   InMemoryVFS: the control. It cannot survive a restart, so it passes only if those checks fail.
//   RELOADS=100 changes the number of offline reloads.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as pw from 'playwright';
import { checker, cleanUp, driver, freshUser, goOffline, goOnline, origin, psql, root, until } from './lib.mjs';

const [platform, vfs = 'auto'] = process.argv.slice(2);
const RELOADS = Number(process.env.RELOADS ?? 10);
const isElectron = platform === 'electron';
const isControl = vfs === 'InMemoryVFS';
const expectedVfs = vfs !== 'default' ? vfs : platform === 'webkit' ? 'OPFSCoopSyncVFS' : 'auto';
// Unique per run, so data left over from an earlier run can never satisfy a check.
const run = randomUUID().slice(0, 8);
const tag = `${platform}-${vfs}${RELOADS === 10 ? '' : `-${RELOADS}-reloads`}`;
const profile = `${root}.profiles/${tag}`;

const results = { platform, vfs, version: null, cases: {} };
const check = checker(tag, results.cases);

let app, page;
let firstLaunch = true;
const { call, ready, has, pendingIs, mustBeOffline } = driver(() => page);
async function launch() {
  if (isElectron) {
    app = await pw._electron.launch({
      args: [root], cwd: root,
      env: { ...process.env, SPIKE_PROFILE: profile, SPIKE_VFS: vfs },
    });
    results.version = await app.evaluate(() => `Electron ${process.versions.electron} (Chromium ${process.versions.chrome})`);
    page = await app.firstWindow();
  } else {
    // Playwright's Firefox exits with "Could not find profile folder" under this machine's real home
    // folder, before any page loads, so it gets a throwaway one. Its profile path is unchanged.
    const home = `${profile}-home`;
    if (platform === 'firefox') for (const d of ['Application Support', 'Caches']) mkdirSync(`${home}/Library/${d}`, { recursive: true });
    const type = platform === 'chrome' ? pw.chromium : pw[platform];
    app = await type.launchPersistentContext(profile, {
      headless: !process.env.HEADED,
      ...(platform === 'firefox' ? { env: { ...process.env, HOME: home, CFFIXED_USER_HOME: home } } : {}),
      ...(platform === 'chrome' ? { channel: 'chrome' } : {}),
    });
    results.version = `${platform} ${app.browser()?.version() ?? ''}`.trim();
    page = app.pages()[0] ?? (await app.newPage());
    await page.goto(vfs === 'default' ? `${origin}/` : `${origin}/?vfs=${vfs}`);
  }
  // Playwright's WebKit keeps site data between profiles, so an earlier run's remembered choice would
  // hide the app's own default. Forget it once, before anything is written.
  if (firstLaunch && vfs === 'default') {
    await page.evaluate(() => localStorage.clear());
    await page.reload();
  }
  firstLaunch = false;
  page.on('console', (m) => process.env.VERBOSE && console.log('  [page]', m.text()));
  await ready();
  const used = await page.evaluate(() => window.spike.vfs);
  if (used !== expectedVfs) throw new Error(`expected VFS ${expectedVfs}, app used ${used}`);
}

rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
mkdirSync(`${root}results`, { recursive: true });

try {
  await goOnline({ web: !isElectron });
  const { email, password, owner } = await freshUser(run);

  await check('online: sign in, first sync, only own rows', async () => {
    await launch();
    if (!isElectron) await until('service worker', () => page.evaluate(() => window.spike.swReady === true));
    await call('signIn', email, password);
    await until('seed row', async () => (await has(`${run}-seed`), true));
    const all = await call('bodies');
    if (all.includes('not-mine')) throw new Error("another owner's row synced");
    return { storage: await call('opfsFiles') };
  });
  if (!page) throw new Error('never launched, so nothing below would mean anything');

  await goOffline();
  await check('offline: write while the backend is down', async () => {
    await mustBeOffline();
    await call('add', `${run}-offline-1`);
    await has(`${run}-seed`, `${run}-offline-1`);
  });
  await check('offline: quit, reopen, row still there and queued', async () => {
    await app.close();
    await launch();
    await mustBeOffline();
    await has(`${run}-seed`, `${run}-offline-1`);
    await pendingIs(1);
  });
  await check(`offline: write after an offline start, then reload ${RELOADS} times`, async () => {
    await call('add', `${run}-offline-2`);
    for (let i = 0; i < RELOADS; i++) {
      await page.reload();
      await ready();
      await has(`${run}-seed`, `${run}-offline-1`, `${run}-offline-2`);
    }
    await pendingIs(2);
  });
  if (isElectron)
    await check('offline: SIGKILL right after a write, reopen, row still there', async () => {
      await call('add', `${run}-offline-3`);
      const proc = app.process();
      const gone = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGKILL');
      await gone;
      await launch();
      await has(`${run}-offline-1`, `${run}-offline-2`, `${run}-offline-3`);
    });
  const written = isElectron ? 3 : 2;
  await check('offline: restart once more before reconnecting', async () => {
    await app.close();
    await launch();
    await mustBeOffline();
    await has(`${run}-offline-1`, `${run}-offline-2`);
    await pendingIs(written);
  });

  if (!isControl) {
    await goOnline({ web: !isElectron });
    await check('reconnect: offline rows reach Postgres', async () => {
      await until('rows in Postgres', () =>
        psql(`select count(*) from public.spike_items where owner_id = '${owner}' and body like '${run}-offline-%'`) === String(written));
      await until('upload queue empty', async () => (await call('pending')) === 0);
    });
    await check('reconnect: a row inserted in Postgres appears in the app', async () => {
      psql(`insert into public.spike_items values (gen_random_uuid(), '${owner}', '${run}-from-postgres')`);
      await until('row in app', async () => (await has(`${run}-from-postgres`), true));
      await page.locator('#items li', { hasText: `${run}-from-postgres` }).waitFor({ timeout: 5000 });
      return { status: await call('status') };
    });
  }
} catch (e) {
  results.cases['harness'] = { pass: false, error: String(e.message ?? e) };
  console.log(`FAIL ${tag}: harness: ${e.stack ?? e}`);
} finally {
  if (page && !page.isClosed()) results.pageErrors = await page.evaluate(() => window.spike?.errors).catch(() => undefined);
  await app?.close().catch(() => {});
  await cleanUp();
}

const cases = Object.entries(results.cases);
const survival = ([name]) => /^offline: (quit|write after|restart)/.test(name);
const lost = ([, c]) => !c.pass && c.error.startsWith('missing ');
results.ok = isControl
  ? cases.filter(survival).length === 3 && cases.every((c) => (survival(c) ? lost(c) : c[1].pass))
  : cases.every(([, c]) => c.pass);
if (isControl) results.note = 'Control: the three checks that need data to survive a restart must fail.';
writeFileSync(`${root}results/${tag}.json`, JSON.stringify(results, null, 2) + '\n');
const note = isControl && results.ok ? ' (control: data lost, as it should be)' : '';
console.log(`${results.ok ? 'PASSED' : 'FAILED'} ${tag} ${results.version}${note}`);
process.exit(results.ok ? 0 : 1);
