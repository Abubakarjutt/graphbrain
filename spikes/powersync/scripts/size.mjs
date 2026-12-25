// Size of the update log after 1,000 keystrokes, one row per keystroke against one row per 500 ms.
// The keystrokes are typed in real time through the app, synced, then measured in Postgres.
// Usage: node scripts/size.mjs [keysPerSecond=5]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import * as Y from 'yjs';
import { cleanUp, driver, freshUser, goOnline, origin, psql, root, until } from './lib.mjs';

const rate = Number(process.argv[2] ?? 5);
const BATCH_MS = 500;
// 1,000 keystrokes of prose typed at the end of the text, every 20th one a backspace.
const prose = 'Offline editing has to survive a train tunnel and still merge cleanly afterwards. ';
let at = 0;
const keys = Array.from({ length: 1000 }, (_, i) => (i % 20 === 19 ? null : prose[at++ % prose.length]));

const run = randomUUID().slice(0, 8);
const docs = { 'one row per keystroke': randomUUID(), [`one row per ${BATCH_MS} ms`]: randomUUID() };
const profile = `${root}.profiles/size`;
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
mkdirSync(`${root}results`, { recursive: true });
let context, ok = false;
try {
  await goOnline({ web: true });
  const { email, password } = await freshUser(run);
  context = await chromium.launchPersistentContext(profile);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`${origin}/`);
  const { call, ready } = driver(() => page);
  await ready();
  await call('signIn', email, password);
  console.log(`typing 1000 keystrokes at ${rate} per second...`);
  const { text, seconds } = await call('typeSession', ...Object.values(docs), keys, 1000 / rate, BATCH_MS);
  await until('upload queue empty', async () => (await call('pending')) === 0, 300_000);

  const results = { keystrokes: keys.length, keysPerSecond: rate, typedSeconds: Math.round(seconds), textChars: text.length, modes: {} };
  for (const [mode, id] of Object.entries(docs)) {
    const where = `from public.spike_updates u where doc_id = '${id}'`;
    const [rows, base64Chars, rowBytes] = psql(`select count(*), sum(length(data)), sum(pg_column_size(u.*)) ${where}`).split('|').map(Number);
    const updates = psql(`select replace(encode(decode(data, 'base64'), 'hex'), E'\\n', '') ${where}`).split('\n').map((h) => Buffer.from(h, 'hex'));
    const doc = new Y.Doc();
    updates.forEach((u) => Y.applyUpdate(doc, u));
    if (doc.getText('body').toString() !== text) throw new Error(`${mode}: rows in Postgres do not rebuild the text`);
    if ((await call('docText', id)) !== text) throw new Error(`${mode}: local rows do not rebuild the text`);
    results.modes[mode] = {
      rows,
      yjsBytes: updates.reduce((n, u) => n + u.length, 0),
      base64Chars,
      postgresRowBytes: rowBytes,
      oneMergedUpdateBytes: Y.mergeUpdates(updates).length,
      snapshotBytes: Y.encodeStateAsUpdate(doc).length,
    };
  }
  console.table(results.modes);
  console.log(JSON.stringify(results));
  writeFileSync(`${root}results/size-${rate}-per-second.json`, JSON.stringify(results, null, 2) + '\n');
  ok = true;
} finally {
  await context?.close().catch(() => {});
  await cleanUp();
}
process.exit(ok ? 0 : 1);
