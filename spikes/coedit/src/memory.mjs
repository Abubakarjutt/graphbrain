// The cases that need no server. Usage: npm run memory
// The concurrent edits run on three layouts: Task 1's nested one, flat lines, and flat lines kept as
// one text. Compaction, refusal and reading run on the nested one; history.mjs has the rest.
import { mkdirSync, writeFileSync } from 'node:fs'
import { BATCH_MS, Client, FlatClient, TextClient, Y, decode, encode, sleep } from './client.mjs'
import { PLAIN, TASKS, scenarios } from './scenarios.mjs'

const results = []
const record = (group, name, problems, detail = {}) => {
  results.push({ group, name, pass: !problems.length, problems, ...detail })
  console.log(`${problems.length ? 'FAIL' : 'PASS'} ${group}: ${name}`)
  for (const p of problems) console.log(`     ${p}`)
  for (const n of detail.notes ?? []) console.log(`     note: ${n}`)
  if (detail.result) console.log(`     ${detail.result}`)
}
const count = (text, word) => text.split(word).length - 1
/** Lost, doubled and undeleted words. */
export function textProblems(text, { once = [], never = [] }) {
  return [
    ...once.filter((w) => count(text, w) === 0).map((w) => `lost: ${w}`),
    ...once.filter((w) => count(text, w) > 1).map((w) => `doubled: ${w} (${count(text, w)} times)`),
    ...never.filter((w) => count(text, w) > 0).map((w) => `not deleted: ${w}`),
  ]
}
function* orders(items) {
  if (items.length < 2) return yield items
  for (let i = 0; i < items.length; i++)
    for (const rest of orders([...items.slice(0, i), ...items.slice(i + 1)])) yield [items[i], ...rest]
}
const sameState = (a, b) => Buffer.compare(Buffer.from(Y.encodeStateVector(a)), Buffer.from(Y.encodeStateVector(b))) === 0
const pending = (doc) => Boolean(doc.store.pendingStructs || doc.store.pendingDs)

async function seedRow(lines, Layout = Client) {
  const c = new Layout('seed')
  await sleep(5)
  c.seed(lines)
  c.flush()
  const { rows } = c // none for an empty text
  c.close()
  return rows
}
/** Everyone edits at the same time without seeing the others. Each step ends up in its own row. */
async function editApart(clients, edits) {
  const steps = Math.max(...Object.values(edits).map((e) => e.length))
  for (let i = 0; i < steps; i++) {
    for (const c of clients) edits[c.name][i]?.(c)
    await sleep(BATCH_MS + 100) // the client's own timer writes the row
  }
  for (const c of clients) {
    if (c.waiting) throw new Error(`${c.name} never wrote its last edits`)
    if (c.rows.length !== edits[c.name].length) throw new Error(`${c.name} wrote ${c.rows.length} rows for ${edits[c.name].length} steps`)
  }
}

async function run(Layout, { group = Layout.layout, name, seed, edits, once, never, together, beside, attrs, oneOf }) {
  const start = await seedRow(seed, Layout)
  const clients = Object.keys(edits).map((n) => new Layout(n, { rows: start }))
  await sleep(20)
  await editApart(clients, edits)
  const problems = []
  const notes = new Set() // odd, but the text is right and everyone has the same
  const own = Object.fromEntries(clients.map((c) => [c.name, [...c.rows]]))
  const all = clients.flatMap((c) => own[c.name])

  // The editors that made the edits, still open.
  for (const c of clients) for (const o of clients) if (o !== c) for (const row of own[o.name]) c.receive(row)
  await sleep(BATCH_MS + 100)
  // Receiving can make an editor write. Those rows are exchanged too, until nobody has any.
  for (let round = 0, sent = clients.map((c) => own[c.name].length); clients.some((c, i) => c.rows.length > sent[i]); round++) {
    if (round === 5) { problems.push('the editors keep answering each other'); break }
    const fresh = clients.map((c, i) => c.rows.slice(sent[i]))
    sent = clients.map((c) => c.rows.length)
    clients.forEach((c, i) => fresh.forEach((rows, j) => { if (i !== j) rows.forEach((row) => c.receive(row)) }))
    await sleep(BATCH_MS + 100)
  }
  const want = clients[0].json()
  for (const c of clients) {
    if (c.json() !== want) problems.push(`${c.name} differs: ${c.shape()}`)
    if (!sameState(c.doc, clients[0].doc)) problems.push(`${c.name} has another Yjs state`)
    if (c.rows.length !== own[c.name].length) notes.add('an open editor wrote a row only because it received some')
  }

  // Each person reopened, receiving the others' rows in every order; then somebody new, receiving all
  // of them, the first text included, in every order. So also a row before the ones it builds on.
  let tried = 0
  const viewer = async (base, order) => {
    const c = new Layout('viewer', { rows: base })
    await sleep(0)
    for (const row of order) c.receive(row)
    tried++
    if (c.json() !== want) problems.push(`order ${tried} differs: ${c.shape()}`)
    if (pending(c.doc)) problems.push(`order ${tried}: rows still waiting for others`)
    if (c.waiting) notes.add('in some orders, a person who only looks writes to the document')
    c.close()
  }
  for (const c of clients)
    for (const order of orders(clients.filter((o) => o !== c).flatMap((o) => own[o.name]))) await viewer([...start, ...own[c.name]], order)
  for (const order of orders([...start, ...all].slice(0, 6))) await viewer([], [...order, ...[...start, ...all].slice(6)])

  const [first] = clients
  problems.push(...textProblems(first.text(), { once, never }))
  if (together && !problems.length && !first.text().split('\n').some((line) => together.every((w) => line.includes(w))))
    problems.push(`in the wrong place: ${together} are not in one line`)
  if (beside && !first.text().includes(beside)) problems.push(`not there: ${beside}`)
  for (const [word, want] of Object.entries(attrs ?? {}))
    for (const [key, value] of Object.entries(want))
      if (first.attrs(word)[key] !== value) problems.push(`${word} has ${key} ${first.attrs(word)[key]}`)
  for (const [word, want] of Object.entries(oneOf ?? {}))
    for (const [key, values] of Object.entries(want))
      if (!values.includes(first.attrs(word)[key])) problems.push(`${word} has ${key} ${first.attrs(word)[key]}`)
  record(group, name, [...new Set(problems)].slice(0, 8), {
    result: clients[0].shape(), notes: [...notes], orders: tried, rowChars: all.map((r) => r.length),
  })
  clients.forEach((c) => c.close())
}

// --- compaction ------------------------------------------------------------
async function compaction() {
  const start = await seedRow([...PLAIN, ...TASKS])
  const [a, b, c] = ['A', 'B', 'C'].map((n) => new Client(n, { rows: start }))
  await sleep(20)
  // A and B are online, C is not.
  const server = [...start]
  const share = async () => {
    await sleep(BATCH_MS + 100)
    for (const [from, to] of [[a, b], [b, a]]) for (const row of from.rows.splice(0)) { server.push(row); to.receive(row) }
  }
  a.remove('bravo', 'charlie'); b.typeAfter('hotel', ' yankee'); await share()
  a.select('golf', 'hotel').toggleBold(); b.typeAfter('milk', ' xray'); await share()
  c.typeAfter('charlie', ' zulu'); await sleep(BATCH_MS + 100)
  c.remove('delta', 'echo'); c.typeAfter('eggs', ' whiskey'); await sleep(BATCH_MS + 100)
  c.typeAfter('zulu', ' victor'); await sleep(BATCH_MS + 100) // builds on C's own unsent row
  const unsent = [...c.rows]
  const uncompacted = [...server, ...unsent]
  const once = 'alpha foxtrot golf hotel india yankee xray zulu whiskey victor milk eggs bread'.split(' ')
  const never = 'bravo charlie delta echo'.split(' ')
  const merge = (rows) => encode(Y.mergeUpdates(rows.map(decode)))
  const open = async (rows) => { const v = new Client('viewer', { rows }); await sleep(0); return v }

  const reference = await open(uncompacted)
  const want = reference.json()
  const cases = {
    'all rows merged, unsent edits arrive after': [merge(server), ...unsent],
    'only the oldest rows merged': [merge(server.slice(0, 3)), ...server.slice(3), ...unsent],
    'merged twice, the unsent edits in the second': [merge([merge(server), ...unsent])],
    'merged with a row missing that arrives later': [merge([...server, unsent[0], unsent[2]]), unsent[1]],
    'merged row and the old rows both arrive': [...server, merge(server), ...unsent, merge(server)],
  }
  for (const [name, rows] of Object.entries(cases)) {
    const problems = []
    let tried = 0
    for (const order of rows.length <= 6 ? orders(rows) : [rows, [...rows].reverse()]) {
      const v = await open(order)
      tried++
      if (v.json() !== want) problems.push(`differs from the uncompacted document: ${v.shape()}`)
      if (pending(v.doc)) problems.push('rows still waiting for others')
      problems.push(...textProblems(v.text(), { once, never }))
      v.close()
    }
    record('compaction', name, [...new Set(problems)], { orders: tried, result: reference.shape(), rowChars: rows.map((r) => r.length) })
  }

  // The open editors: C comes back and finds only the merged row.
  const merged = merge(server)
  c.receive(merged)
  for (const row of unsent) { a.receive(row); b.receive(row) }
  a.receive(merged) // A already had every row in it
  await sleep(BATCH_MS + 100)
  const problems = [a, b, c].filter((x) => x.json() !== want).map((x) => `${x.name} differs: ${x.shape()}`)
  if (a.rows.length || b.rows.length || c.rows.length !== unsent.length) problems.push('an editor wrote a row because it received one')
  problems.push(...textProblems(c.text(), { once, never }))
  record('compaction', 'the open editors, one of them back from offline', problems, {
    rowChars: { before: server.map((r) => r.length), merged: merged.length },
  })
  ;[a, b, c, reference].forEach((x) => x.close())
}

// --- refusal ---------------------------------------------------------------
async function refusal() {
  const start = await seedRow(PLAIN)
  const [a, b] = ['A', 'B'].map((n) => new Client(n, { rows: start }))
  await sleep(20)
  a.typeAfter('alpha', ' yankee'); b.typeAfter('hotel', ' zulu'); b.remove('charlie'); await sleep(BATCH_MS + 100)
  b.typeAfter('zulu', ' whiskey'); await sleep(BATCH_MS + 100)
  const server = [...start, ...a.rows]
  const dropped = [...b.rows]
  for (const row of a.rows) b.receive(row)
  const before = b.text()

  const rebuilt = new Client('B', { rows: server })
  a.receive(server[1]); await sleep(5)
  const problems = textProblems(rebuilt.text(), { once: ['alpha', 'yankee', 'charlie', 'hotel'], never: ['zulu', 'whiskey'] })
  if (rebuilt.json() !== a.json()) problems.push(`B differs from A: ${rebuilt.shape()}`)
  // A new edit from the rebuilt document must reach A.
  rebuilt.typeAfter('india', ' xray'); await sleep(BATCH_MS + 100)
  for (const row of rebuilt.rows) a.receive(row)
  if (rebuilt.json() !== a.json() || count(a.text(), 'xray') !== 1) problems.push('an edit after the rebuild did not reach A')
  record('refusal', 'the refused text is gone after a rebuild, and new edits still arrive', problems, { result: a.shape() })

  const copy = new Client('copy', { rows: [...server, ...dropped] }); await sleep(5)
  const recovered = textProblems(copy.text(), { once: ['zulu', 'whiskey', 'yankee'], never: ['charlie'] })
  if (copy.text() !== before) recovered.push('the copy is not what B saw')
  record('refusal', 'the refused text can be read from the dropped rows on a copy', recovered, { result: copy.text() })

  // The dropped rows on their own, without the rows they build on.
  const alone = new Client('alone', { rows: dropped }); await sleep(5)
  record('refusal', 'the dropped rows need the server rows to be read', alone.text().includes('zulu') ? ['readable alone'] : [], { result: JSON.stringify(alone.text()) })

  // Only B's first row is refused; the second, already queued from the same document, gets in.
  const other = new Client('other', { rows: [...server, dropped[1]] }); await sleep(5)
  const stuck = pending(other.doc)
  record('refusal', 'one row refused, a later one of the same document accepted',
    count(other.text(), 'whiskey') ? [] : [`the accepted text never appears; waiting for the refused row: ${stuck}`], { result: other.shape() })
  ;[a, b, rebuilt, copy, alone, other].forEach((x) => x.close())
}

/** Only looking at a description must not write to it. */
async function reading() {
  for (const trailingNode of [true, false])
    for (const [what, html] of [['text', PLAIN], ['a list last', TASKS]]) {
      // Written by an editor without the trailing paragraph, so opening it could add one.
      const w = new Client('writer', { trailingNode: false }); await sleep(5)
      w.seed(html); w.flush()
      const readers = [0, 1].map(() => new Client('reader', { rows: w.rows, trailingNode }))
      await sleep(BATCH_MS + 100)
      const wrote = readers.map((r) => r.rows.length)
      record('reading', `opening a description ending in ${what}, trailing paragraph ${trailingNode ? 'on' : 'off'}`,
        wrote.some(Boolean) ? [`rows written by opening it: ${wrote}`] : [], { result: readers[0].shape() })
      ;[w, ...readers].forEach((x) => x.close())
    }
}

const ONLY = process.env.ONLY // one layout, without writing results
for (const Layout of [Client, FlatClient, TextClient].filter((l) => !ONLY || l.layout === ONLY))
  for (const s of scenarios) if ((!s.flat || Layout !== Client) && (!s.mention || Layout === TextClient)) await run(Layout, s)
if (ONLY) process.exit(results.some((r) => !r.pass) ? 1 : 0)
// Other ways to perform Enter, on flat lines.
const plain = PLAIN.flatMap((line) => line.text.split(' '))
for (const how of ['enterInSteps', 'enterKeepingTail'])
  for (const [name, A, B, more] of [
    ['typing after the point', [(c) => c[how]('charlie')], [(c) => c.typeAfter('echo', ' zulu')], { once: [...plain, 'zulu'], together: ['echo', 'zulu'] }],
    ['typing before the point', [(c) => c[how]('charlie')], [(c) => c.typeAfter('alpha', ' zulu')], { once: [...plain, 'zulu'], together: ['alpha', 'zulu'] }],
    ['both split', [(c) => c[how]('bravo')], [(c) => c[how]('delta')], { once: plain }],
  ]) await run(FlatClient, { group: how, name, seed: PLAIN, edits: { A, B }, ...more })
await compaction()
await refusal()
await reading()
mkdirSync(new URL('../results/', import.meta.url), { recursive: true })
writeFileSync(new URL('../results/memory.json', import.meta.url), JSON.stringify(results, null, 1) + '\n')
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed; ${results.reduce((n, r) => n + (r.orders ?? 0), 0)} orders tried`)
process.exit(failed.length ? 1 : 0)
