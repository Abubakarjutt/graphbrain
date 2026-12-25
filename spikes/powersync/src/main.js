import { PowerSyncDatabase, Schema, Table, column, UpdateType } from '@powersync/web';
import { createClient } from '@supabase/supabase-js';

// ?vfs= wins and is remembered, because an installed app opens at "/" without it. A Safari Dock app
// starts with empty storage and cannot see what Safari remembered, so Safari also gets its own default.
const isSafari = navigator.vendor.startsWith('Apple') && /Version\/.*Safari\//.test(navigator.userAgent);
const asked = new URLSearchParams(location.search).get('vfs');
if (asked) localStorage.setItem('vfs', asked);
const vfs = asked ?? localStorage.getItem('vfs') ?? (isSafari ? 'OPFSCoopSyncVFS' : 'auto');
const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY);
const errors = [];
addEventListener('error', (e) => errors.push(String(e.message)));
addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));

const db = new PowerSyncDatabase({
  schema: new Schema({ spike_items: new Table({ owner_id: column.text, body: column.text }) }),
  database: { dbFilename: `spike-${vfs}.db`, vfs },
});

const session = async () => (await supabase.auth.getSession()).data.session;

const authenticator = {
  async resolveCredentials() {
    const s = await session();
    if (!s) throw new Error('not signed in');
    return s.access_token;
  },
};

async function upload({ database }) {
  const tx = await database.getNextCrudTransaction();
  if (!tx) return;
  for (const op of tx.crud) {
    const table = supabase.from(op.table);
    const { error } =
      op.op === UpdateType.PUT ? await table.upsert({ ...op.opData, id: op.id })
      : op.op === UpdateType.PATCH ? await table.update(op.opData).eq('id', op.id)
      : await table.delete().eq('id', op.id);
    if (error) throw new Error(`upload: ${error.code} ${error.message}`);
  }
  await tx.complete();
}

const connect = () =>
  db.connect({ powerSyncEndpoint: import.meta.env.VITE_POWERSYNC_URL, authenticator, upload });

async function opfsFiles() {
  const names = [];
  try {
    for await (const [name] of (await navigator.storage.getDirectory()).entries()) names.push(name);
  } catch (e) {
    names.push(`OPFS error: ${e}`);
  }
  return names;
}

window.spike = {
  errors,
  vfs,
  opfsFiles,
  async signIn(email, password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    await connect();
  },
  async add(body) {
    const id = crypto.randomUUID();
    const s = await session();
    await db.execute('INSERT INTO spike_items (id, owner_id, body) VALUES (?, ?, ?)', [id, s.user.id, body]);
    return id;
  },
  bodies: async () => (await db.getAll('SELECT body FROM spike_items ORDER BY body')).map((r) => r.body),
  pending: async () => (await db.get('SELECT count(*) AS n FROM ps_crud')).n,
  status: () => ({
    connected: db.currentStatus.connected,
    hasSynced: db.currentStatus.hasSynced,
    connecting: db.currentStatus.connecting,
  }),
  // True only if a request actually gets an answer.
  reachable: (url) => fetch(url, { mode: 'no-cors', cache: 'no-store' }).then(() => true, () => false),
};

// The form is for hand checks; the scripts call window.spike directly.
const $ = (id) => document.getElementById(id);
const act = (id, fn) => $(id).addEventListener('click', async () => {
  $('message').textContent = '';
  try { await fn(); } catch (e) { $('message').textContent = `Problem: ${e.message ?? e}`; }
});
$('vfs').value = vfs;
$('vfs').addEventListener('change', () => {
  localStorage.setItem('vfs', $('vfs').value);
  location.assign('/');
});
act('sign-in', async () => {
  const [email, password] = [$('email').value, $('password').value];
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error?.code === 'invalid_credentials') {
    const { error: signUpError } = await supabase.auth.signUp({ email, password });
    if (signUpError) throw signUpError;
  } else if (error) throw error;
  await connect();
});
act('add', () => window.spike.add($('body').value || new Date().toLocaleTimeString()));
async function showState() {
  const s = await session().catch(() => null);
  $('state').textContent = [
    `Signed in: ${s ? s.user.email : 'no'}`,
    `Sync service: ${db.currentStatus.connected ? 'connected' : 'not connected'}`,
    `Rows waiting to upload: ${await window.spike.pending()}`,
    `Saved for offline use: ${window.spike.swReady ? 'yes' : 'not yet'}`,
  ].join('\n');
}

try {
  await db.init();
  showState();
  setInterval(showState, 1000);
  if (location.protocol.startsWith('http')) {
    await navigator.serviceWorker.register('/sw.js');
    navigator.serviceWorker.ready.then(() => (window.spike.swReady = true));
  }
  db.watch('SELECT body FROM spike_items ORDER BY body', [], {
    onResult: (r) => {
      const ul = document.getElementById('items');
      ul.replaceChildren(...(r.rows?._array ?? []).map((row) => Object.assign(document.createElement('li'), { textContent: row.body })));
    },
  });
  // Do not await: offline, this keeps retrying in the background.
  if (await session()) connect();
  document.getElementById('status').textContent = 'ready';
} catch (e) {
  document.getElementById('status').textContent = `failed: ${e?.stack ?? e}`;
}
