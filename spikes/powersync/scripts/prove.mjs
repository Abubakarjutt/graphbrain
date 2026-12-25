// Usage: node scripts/prove.mjs <electron|chromium|chrome|firefox|webkit> <vfs>
// Offline is real: the PowerSync and Supabase gateway containers are stopped, and for browsers the
// static server is killed, so nothing the app talks to is listening.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as pw from 'playwright';

const [platform, vfs = 'auto'] = process.argv.slice(2);
const root = new URL('..', import.meta.url).pathname;
// Unique per run, so data left over from an earlier run can never satisfy a check.
const run = randomUUID().slice(0, 8);
const tag = `${platform}-${vfs}`;
const profile = `${root}.profiles/${tag}`;
const origin = 'http://localhost:4173';
const POWERSYNC = 'http://127.0.0.1:8080';
const SUPABASE = 'http://127.0.0.1:54321';
const BACKEND = ['graphbrain-powersync-powersync-1', 'supabase_kong_graphbrain'];
const isElectron = platform === 'electron';
const RELOADS = Number(process.env.RELOADS ?? 10);

const results = { platform, vfs, version: null, cases: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const psql = (sql) =>
  docker('exec', 'supabase_db_graphbrain', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atqc', sql);

async function until(what, fn, ms = 60_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { if ((last = await fn())) return last; } catch (e) { last = e; }
    await sleep(300);
  }
  throw new Error(`timed out: ${what} (last: ${last})`);
}
const answers = (url) => fetch(url).then(() => true, () => false);

async function check(name, fn) {
  try {
    const detail = await fn();
    results.cases[name] = { pass: true, ...(detail === undefined ? {} : { detail }) };
    console.log(`PASS ${tag}: ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
  } catch (e) {
    results.cases[name] = { pass: false, error: String(e.message ?? e).slice(0, 1500) };
    console.log(`FAIL ${tag}: ${name}: ${results.cases[name].error}`);
  }
}

let server;
process.on('exit', () => server?.kill());
process.on('SIGTERM', () => process.exit(143));
async function startServer() {
  if (isElectron) return;
  if (await answers(origin)) throw new Error('port 4173 is already in use');
  server = spawn(process.execPath, [`${root}scripts/serve.mjs`], { stdio: 'inherit' });
  await until('static server', () => answers(origin));
}
async function stopServer() {
  if (!server) return;
  const s = server; server = null;
  await new Promise((r) => { s.once('exit', r); s.kill(); });
}
async function goOffline() {
  docker('stop', '-t', '2', ...BACKEND);
  await stopServer();
  for (const u of isElectron ? [POWERSYNC, SUPABASE] : [POWERSYNC, SUPABASE, origin])
    if (await answers(u)) throw new Error(`${u} still answers`);
}
async function goOnline() {
  docker('start', ...BACKEND);
  await until('PowerSync up', async () => (await fetch(`${POWERSYNC}/probes/liveness`)).ok);
  await until('Supabase up', async () => (await fetch(`${SUPABASE}/auth/v1/health`)).status < 500);
  await startServer();
}

let app, page;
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
    await page.goto(`${origin}/?vfs=${vfs}`);
  }
  page.on('console', (m) => process.env.VERBOSE && console.log('  [page]', m.text()));
  await ready();
}
async function ready() {
  const text = await until('app ready', async () => {
    const t = await page.locator('#status').textContent({ timeout: 2000 });
    return t !== 'starting' && t;
  }, 30_000);
  if (text !== 'ready') throw new Error(`app did not start: ${text}`);
}
const call = (fn, ...args) => page.evaluate(([f, a]) => window.spike[f](...a), [fn, args]);
async function has(...bodies) {
  const got = await call('bodies');
  const missing = bodies.filter((b) => !got.includes(b));
  if (missing.length) throw new Error(`missing ${missing}; have ${got}`);
}
const mustBeOffline = async () => {
  for (const u of [`${POWERSYNC}/probes/liveness`, `${SUPABASE}/auth/v1/health`])
    if (await call('reachable', u)) throw new Error(`${u} reachable from the page`);
};

rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
mkdirSync(`${root}results`, { recursive: true });
psql('truncate public.spike_items');

const env = Object.fromEntries((await import('node:fs')).readFileSync(`${root}.env`, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s)));
const email = `spike-${randomUUID()}@example.com`;
const password = randomUUID();

try {
  await goOnline();
  const res = await fetch(`${SUPABASE}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: env.VITE_SUPABASE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`signup ${res.status} ${await res.text()}`);
  const owner = (await res.json()).user.id;
  const other = randomUUID();
  psql(`insert into auth.users (id, email) values ('${other}', '${other}@example.com');
        insert into public.spike_items values (gen_random_uuid(), '${owner}', '${run}-seed'), (gen_random_uuid(), '${other}', 'not-mine')`);

  await check('online: sign in, first sync, only own rows', async () => {
    await launch();
    if (!isElectron) await until('service worker', () => page.evaluate(() => window.spike.swReady === true));
    await page.evaluate(([e, p]) => window.spike.signIn(e, p), [email, password]);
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
  await check('offline: quit, reopen, row still there', async () => {
    await app.close();
    await launch();
    await mustBeOffline();
    await has(`${run}-seed`, `${run}-offline-1`);
    return { pending: await call('pending') };
  });
  await check(`offline: write after an offline start, then reload ${RELOADS} times`, async () => {
    await call('add', `${run}-offline-2`);
    for (let i = 0; i < RELOADS; i++) {
      await page.reload();
      await ready();
      await has(`${run}-seed`, `${run}-offline-1`, `${run}-offline-2`);
    }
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

  await check('restart offline once more before reconnecting', async () => {
    await app.close();
    await launch();
    await mustBeOffline();
    await has(`${run}-offline-1`, `${run}-offline-2`);
  });

  await goOnline();
  await check('reconnect: offline rows reach Postgres', async () => {
    const want = isElectron ? 3 : 2;
    await until('rows in Postgres', () =>
      psql(`select count(*) from public.spike_items where owner_id = '${owner}' and body like '${run}-offline-%'`) === String(want));
    await until('upload queue empty', async () => (await call('pending')) === 0);
  });
  await check('reconnect: a row inserted in Postgres appears in the app', async () => {
    psql(`insert into public.spike_items values (gen_random_uuid(), '${owner}', '${run}-from-postgres')`);
    await until('row in app', async () => (await has(`${run}-from-postgres`), true));
    await page.locator('#items li', { hasText: `${run}-from-postgres` }).waitFor({ timeout: 5000 });
    return { status: await call('status') };
  });
} catch (e) {
  results.cases['harness'] = { pass: false, error: String(e.stack ?? e) };
  console.log(`FAIL ${tag}: harness: ${e.stack ?? e}`);
} finally {
  if (page && !page.isClosed()) results.pageErrors = await page.evaluate(() => window.spike?.errors).catch(() => undefined);
  await app?.close().catch(() => {});
  await stopServer();
  docker('start', ...BACKEND);
  writeFileSync(`${root}results/${tag}.json`, JSON.stringify(results, null, 2));
}
const failed = Object.values(results.cases).some((c) => !c.pass);
console.log(`${failed ? 'FAILED' : 'PASSED'} ${tag} ${results.version}`);
process.exit(failed ? 1 : 0);
