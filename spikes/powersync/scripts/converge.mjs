// Proof 3: two offline clients edit one Yjs document, then reconnect.
// Usage: node scripts/converge.mjs [browserA] [browserB]   (chromium, chrome or webkit)
// Control, in the same run: the same edits to a plain text column (no Yjs) must FAIL the same
// "both insertions present" check, which shows the check can catch a lost edit.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as pw from 'playwright';
import * as Y from 'yjs';
import { checker, cleanUp, driver, freshUser, goOffline, goOnline, origin, psql, root, until } from './lib.mjs';

const [a = 'chromium', b = 'chromium'] = process.argv.slice(2);
const tag = `converge-${a}-${b}`;
const run = randomUUID().slice(0, 8);
const results = { clients: [a, b], cases: {} };
const check = checker(tag, results.cases);

async function client(name, type) {
  const profile = `${root}.profiles/${tag}-${name}`;
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const context = await pw[type === 'chrome' ? 'chromium' : type].launchPersistentContext(profile, {
    headless: !process.env.HEADED, ...(type === 'chrome' ? { channel: 'chrome' } : {}),
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(`${origin}/`);
  const c = { name, context, page, ...driver(() => page) };
  await c.ready();
  await until('service worker', () => page.evaluate(() => window.spike.swReady === true));
  return c;
}

const docId = randomUUID();
const noteId = randomUUID();
const SEED = 'The quick brown fox.';
// Both clients insert at index 4 (the hardest case) and also somewhere of their own.
const EDITS = {
  A: [{ at: 4, text: `very-${run}-A ` }, { at: 0, text: '[start by A] ' }],
  B: [{ at: 4, text: `very-${run}-B ` }, { atEnd: true, text: ' [end by B]' }],
};
const inserted = Object.values(EDITS).flat().map((e) => e.text);
function bothKept(text) {
  const missing = [SEED.slice(0, 4), SEED.slice(4), ...inserted].filter((s) => !text.includes(s));
  if (missing.length) throw new Error(`lost ${JSON.stringify(missing)} from ${JSON.stringify(text)}`);
}

let A, B;
mkdirSync(`${root}results`, { recursive: true });
try {
  await goOnline({ web: true });
  const { email, password, owner } = await freshUser(run);
  const rowsInPostgres = () => Number(psql(`select count(*) from public.spike_updates where doc_id = '${docId}'`));
  [A, B] = [await client('A', a), await client('B', b)];

  await check('online: both clients start from the same seed', async () => {
    for (const c of [A, B]) await c.call('signIn', email, password);
    await A.call('insertText', docId, 0, SEED);
    psql(`insert into public.spike_items values ('${noteId}', '${owner}', '${SEED}')`);
    for (const c of [A, B]) {
      await until(`${c.name} has seed`, async () =>
        (await c.call('docText', docId)) === SEED && (await c.call('bodyOf', noteId)) === SEED);
      await until(`${c.name} queue empty`, async () => (await c.call('pending')) === 0);
    }
    if (rowsInPostgres() !== 1) throw new Error('seed update not in Postgres');
  });

  await goOffline();
  const offlineText = {};
  await check('offline: each client inserts its own text', async () => {
    for (const c of [A, B]) {
      await c.mustBeOffline();
      let text = SEED;
      for (const e of EDITS[c.name]) text = await c.call('insertText', docId, e.atEnd ? text.length : e.at, e.text);
      // The control: the same edits to one plain column.
      await c.call('setBody', noteId, text);
    }
    for (const c of [A, B]) {
      await c.page.reload(); // the edits must come back from disk, not from memory
      await c.ready();
      await c.mustBeOffline();
      await c.pendingIs(EDITS[c.name].length + 1);
      offlineText[c.name] = await c.call('docText', docId);
    }
    for (const [me, them] of [['A', 'B'], ['B', 'A']]) {
      for (const e of EDITS[me]) if (!offlineText[me].includes(e.text)) throw new Error(`${me} lost its own edit`);
      for (const e of EDITS[them]) if (offlineText[me].includes(e.text)) throw new Error(`${me} already has ${them}'s edit`);
    }
    if (rowsInPostgres() !== 1) throw new Error('offline edits reached Postgres');
    return offlineText;
  });

  await goOnline({ web: true });
  await check('reconnect: identical text on both, with every insertion', async () => {
    const want = 1 + inserted.length;
    for (const c of [A, B])
      await until(`${c.name} synced`, async () =>
        (await c.call('pending')) === 0 && (await c.call('updateCount', docId)) === want);
    const [textA, textB] = [await A.call('docText', docId), await B.call('docText', docId)];
    if (textA !== textB) throw new Error(`diverged: ${JSON.stringify(textA)} vs ${JSON.stringify(textB)}`);
    bothKept(textA);
    const length = SEED.length + inserted.join('').length;
    if (textA.length !== length) throw new Error(`expected ${length} characters (no duplicates), got ${textA.length}`);
    const doc = new Y.Doc();
    for (const data of psql(`select data from public.spike_updates where doc_id = '${docId}'`).split('\n'))
      Y.applyUpdate(doc, Buffer.from(data.replace(/\s/g, ''), 'base64'));
    if (doc.getText('body').toString() !== textA) throw new Error('Postgres rows give different text');
    return { text: textA, updateRows: want };
  });

  await check('control: without Yjs, the same check catches a lost edit', async () => {
    let bodies;
    await until('plain column settled', async () => {
      bodies = [await A.call('bodyOf', noteId), await B.call('bodyOf', noteId)];
      return bodies[0] === bodies[1] && bodies[0] === psql(`select body from public.spike_items where id = '${noteId}'`);
    });
    try {
      bothKept(bodies[0]);
    } catch (e) {
      return { converged: bodies[0], caught: e.message.slice(0, 200) };
    }
    throw new Error(`last-write-wins kept both edits, so the check proves nothing: ${bodies[0]}`);
  });
} catch (e) {
  results.cases.harness = { pass: false, error: String(e.message ?? e) };
  console.log(`FAIL ${tag}: harness: ${e.stack ?? e}`);
} finally {
  for (const c of [A, B]) await c?.context.close().catch(() => {});
  await cleanUp();
}
results.ok = Object.values(results.cases).every((c) => c.pass);
writeFileSync(`${root}results/${tag}.json`, JSON.stringify(results, null, 2) + '\n');
console.log(`${results.ok ? 'PASSED' : 'FAILED'} ${tag}`);
process.exit(results.ok ? 0 : 1);
