import { PowerSyncDatabase, Schema, Table, column, UpdateType } from '@powersync/web';
import { createClient } from '@supabase/supabase-js';
import * as Y from 'yjs';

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
  schema: new Schema({
    spike_items: new Table({ owner_id: column.text, body: column.text }),
    spike_updates: new Table({ doc_id: column.text, owner_id: column.text, data: column.text }, { indexes: { doc: ['doc_id'] } }),
  }),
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
    // spike_updates is append-only: a retried upload must be ignored, not turned into an UPDATE.
    const { error } =
      op.op === UpdateType.PUT ? await table.upsert({ ...op.opData, id: op.id }, { ignoreDuplicates: op.table === 'spike_updates' })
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

// --- Yjs documents: each local edit becomes one append-only row ---
const toBase64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const updateRows = (docId) => db.getAll('SELECT data FROM spike_updates WHERE doc_id = ?', [docId]);
const applyRows = (doc, rows) =>
  doc.transact(() => rows.forEach((r) => Y.applyUpdate(doc, fromBase64(r.data))), 'db');
const appendUpdate = async (docId, update) => {
  const s = await session();
  await db.execute('INSERT INTO spike_updates (id, doc_id, owner_id, data) VALUES (?, ?, ?, ?)',
    [crypto.randomUUID(), docId, s.user.id, toBase64(update)]);
};

// One live Y.Doc per document, as an editor would hold it. A new Y.Doc per edit would add a new
// Yjs client ID every time and inflate the data.
const docs = new Map();
async function openDoc(docId) {
  if (!docs.has(docId)) docs.set(docId, new Y.Doc());
  applyRows(docs.get(docId), await updateRows(docId));
  return docs.get(docId);
}
function edit(doc, fn) {
  let update;
  const keep = (u) => (update = u);
  doc.on('update', keep);
  doc.transact(() => fn(doc.getText('body')), 'local');
  doc.off('update', keep);
  return update;
}

window.spike = {
  async insertText(docId, index, text) {
    const doc = await openDoc(docId);
    await appendUpdate(docId, edit(doc, (t) => t.insert(index, text)));
    return doc.getText('body').toString();
  },
  // Read back from the local database only, into a fresh Y.Doc.
  async docText(docId) {
    const doc = new Y.Doc();
    applyRows(doc, await updateRows(docId));
    return doc.getText('body').toString();
  },
  updateCount: async (docId) => (await updateRows(docId)).length,
  // Types the keystrokes in real time. Each update goes to docEach at once, and also into a buffer
  // that is merged and written to docBatched every batchMs. A keystroke is a character, or null for
  // backspace.
  async typeSession(docEach, docBatched, keys, gapMs, batchMs) {
    const doc = new Y.Doc();
    let buffer = [];
    const writes = [];
    const flush = () => {
      if (!buffer.length) return;
      writes.push(appendUpdate(docBatched, Y.mergeUpdates(buffer)));
      buffer = [];
    };
    const timer = setInterval(flush, batchMs);
    const start = performance.now();
    for (const [i, key] of keys.entries()) {
      const update = edit(doc, (t) => (key === null ? t.delete(t.length - 1, 1) : t.insert(t.length, key)));
      buffer.push(update);
      writes.push(appendUpdate(docEach, update));
      await new Promise((r) => setTimeout(r, Math.max(0, start + (i + 1) * gapMs - performance.now())));
    }
    clearInterval(timer);
    flush();
    await Promise.all(writes);
    return { text: doc.getText('body').toString(), seconds: (performance.now() - start) / 1000 };
  },
  // Sets the whole body of one row: plain last-write-wins, for the control.
  setBody: (id, body) => db.execute('UPDATE spike_items SET body = ? WHERE id = ?', [body, id]),
  bodyOf: async (id) => (await db.get('SELECT body FROM spike_items WHERE id = ?', [id])).body,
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
