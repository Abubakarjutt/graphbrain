// Shared by prove.mjs and install-chrome.mjs.
// Offline is real: goOffline stops the PowerSync and Supabase gateway containers and kills the static
// server, then checks that nothing the app talks to still answers.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export const root = new URL('..', import.meta.url).pathname;
export const origin = 'http://localhost:4173';
export const POWERSYNC = 'http://127.0.0.1:8080';
export const SUPABASE = 'http://127.0.0.1:54321';
const BACKEND = ['graphbrain-powersync-powersync-1', 'supabase_kong_graphbrain'];

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
export const psql = (sql) =>
  docker('exec', 'supabase_db_graphbrain', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atqc', sql);
export const answers = (url) => fetch(url).then(() => true, () => false);

export async function until(what, fn, ms = 60_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { if ((last = await fn())) return last; } catch (e) { last = e; }
    await sleep(300);
  }
  throw new Error(`timed out: ${what} (last: ${last})`);
}

let server;
process.on('exit', () => server?.kill());
process.on('SIGTERM', () => process.exit(143));
async function startServer() {
  if (await answers(origin)) throw new Error('port 4173 is already in use');
  server = spawn(process.execPath, [`${root}scripts/serve.mjs`], { stdio: 'ignore' });
  await until('static server', () => answers(origin));
}
async function stopServer() {
  if (!server) return;
  const s = server; server = null;
  await new Promise((r) => { s.once('exit', r); s.kill(); });
}
export async function goOffline() {
  docker('stop', '-t', '2', ...BACKEND);
  await stopServer();
  for (const u of [POWERSYNC, SUPABASE, origin]) if (await answers(u)) throw new Error(`${u} still answers`);
}
export async function goOnline({ web }) {
  docker('start', ...BACKEND);
  await until('PowerSync up', async () => (await fetch(`${POWERSYNC}/probes/liveness`)).ok);
  await until('Supabase up', async () => (await fetch(`${SUPABASE}/auth/v1/health`)).status < 500);
  if (web) await startServer();
}
export async function cleanUp() {
  await stopServer();
  docker('start', ...BACKEND);
}

/** Empties the table, then creates a fresh user with one row, plus a row that belongs to someone else. */
export async function freshUser(run) {
  psql('truncate public.spike_items');
  const env = Object.fromEntries(readFileSync(`${root}.env`, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s)));
  const email = `spike-${randomUUID()}@example.com`;
  const password = randomUUID();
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
  return { email, password, owner };
}

/** Records named checks in `cases` and prints each one. */
export const checker = (tag, cases) => async (name, fn) => {
  try {
    const detail = await fn();
    cases[name] = { pass: true, ...(detail === undefined ? {} : { detail }) };
    console.log(`PASS ${tag}: ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
  } catch (e) {
    cases[name] = { pass: false, error: String(e.message ?? e).slice(0, 1500) };
    console.log(`FAIL ${tag}: ${name}: ${cases[name].error}`);
  }
};

/** Helpers that talk to window.spike in whichever page getPage() returns. */
export function driver(getPage) {
  const call = (fn, ...args) => getPage().evaluate(([f, a]) => window.spike[f](...a), [fn, args]);
  return {
    call,
    async ready() {
      const text = await until('app ready', async () => {
        const t = await getPage().locator('#status').textContent({ timeout: 2000 });
        return t !== 'starting' && t;
      }, 30_000);
      if (text !== 'ready') throw new Error(`app did not start: ${text}`);
    },
    async has(...bodies) {
      const got = await call('bodies');
      const missing = bodies.filter((b) => !got.includes(b));
      if (missing.length) throw new Error(`missing ${missing}; have ${got}`);
    },
    async pendingIs(n) {
      const got = await call('pending');
      if (got !== n) throw new Error(`expected ${n} rows waiting to upload, found ${got}`);
    },
    async mustBeOffline() {
      for (const u of [`${POWERSYNC}/probes/liveness`, `${SUPABASE}/auth/v1/health`])
        if (await call('reachable', u)) throw new Error(`${u} reachable from the page`);
    },
  };
}
