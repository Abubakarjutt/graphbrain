// Can every word that was typed be found again? Usage: npm run history
import { mkdirSync, writeFileSync } from 'node:fs'
import { Client, FlatClient, TextClient, Y, decode, encode, sleep } from './client.mjs'
import { asSeen, compact, everTyped, historyDoc, lost } from './find.mjs'
import { PLAIN, scenarios } from './scenarios.mjs'

const layouts = [Client, FlatClient, TextClient]
const results = { cases: [], random: [], fuzz: [], crashes: [], sizes: {} }
const chars = (rows) => rows.reduce((n, r) => n + r.length, 0)
const count = (text, word) => text.split(word).length - 1
const open = async (Layout, rows) => { const c = new Layout('viewer', { rows }); await sleep(0); return c }
const jsonOf = async (Layout, rows) => { const c = await open(Layout, rows); const json = c.json(); c.close(); return json }

/** One case: `late` was offline. The others' rows are compacted before `late`'s arrive, and all again after. */
async function tryCase(Layout, { name, seed, edits, once = [], never = [] }) {
  const s = new Layout('seed'); await sleep(0)
  s.seed(seed); s.flush()
  const clients = Object.keys(edits).map((n) => new Layout(n, { rows: s.rows })); await sleep(0)
  for (const c of clients) for (const edit of edits[c.name]) { edit(c); c.flush() }
  const all = [...s.rows, ...clients.flatMap((c) => c.rows)]
  const now = await open(Layout, all)
  const words = [...once, ...never]
  const reallyLost = once.filter((w) => count(now.text(), w) === 0)

  const out = {}
  for (const [how, squash] of Object.entries(compact)) {
    const problems = new Set()
    let found
    for (const late of clients) {
      const before = squash([...s.rows, ...clients.filter((c) => c !== late).flatMap((c) => c.rows)])
      const arrived = [before, ...late.rows]
      const stored = [squash(arrived)]
      if ((await jsonOf(Layout, stored)) !== now.json()) problems.add('another document than without compaction')
      const typed = everTyped(stored).join('\n')
      const missing = words.filter((w) => !typed.includes(w))
      if (missing.length) problems.add(`not in history: ${missing.join(', ')}`)
      // Looked for when the late rows arrive, and again in what is stored after that.
      for (const [when, rows] of [['on arrival', arrived], ['later', stored]]) {
        found = lost(rows)
        const text = found.map((f) => f.text).join('\n')
        if (reallyLost.some((w) => !text.includes(w)) || (!reallyLost.length && found.length))
          problems.add(`${when}: lost ${reallyLost}, but found ${JSON.stringify(text)}`)
      }
      for (const c of clients)
        for (const { snapshot, json } of c.views) {
          let seen
          try { seen = await jsonOf(Layout, [encode(Y.encodeStateAsUpdate(asSeen(stored, snapshot)))]) } catch (e) { seen = e.message }
          if (seen !== json) problems.add('what a person saw cannot be rebuilt')
        }
    }
    out[how] = [...problems]
    if (how === 'merge') out.lost = lost(all).map(({ text, line }) => ({ text, line }))
  }
  results.cases.push({ layout: Layout.layout, name, reallyLost, ...out })
  ;[s, now, ...clients].forEach((c) => c.close())
}

// --- random edits ----------------------------------------------------------
function random(seed) { // mulberry32, so that a failure can be repeated
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
/**
 * `how` the server compacts: `merge` or `keep` for one row, or `two`: a row with deleted text for the
 * server's history and one without it for the devices. Before each time it looks for lost text and
 * sets it aside.
 */
async function fuzz(Layout, seed, how) {
  const next = random(seed)
  const pick = (list) => list[Math.floor(next() * list.length)]
  let n = 0
  const [typed, removed] = [new Set(PLAIN.flatMap((l) => l.text.split(' '))), new Set()]
  const id = () => 1 + Math.floor(next() * 1e9)
  const s = new Layout('seed', { id: id() }); await sleep(0)
  s.seed(PLAIN); s.flush()
  const clients = ['A', 'B', 'C'].map((name) => new Layout(name, { rows: s.rows, id: id() })); await sleep(0)
  let server = [...s.rows]
  let aside = ''
  let [history, deviceRow] = [[], null]
  const compactNow = () => {
    const rows = how === 'two' ? [...history, ...server.filter((row) => row !== deviceRow)] : server
    aside += lost(rows).map((f) => `${f.text}\n`).join('')
    history = [compact[how === 'two' ? 'keep' : how](rows)]
    server = how === 'two' ? [deviceRow = compact.drop(server)] : history
  }
  const had = new Map(clients.map((c) => [c, 0])) // rows of the client already sent
  const got = new Map(clients.map((c) => [c, new Set(server)]))
  const views = []
  const edit = (c) => {
    const here = [...typed].filter((w) => count(c.text(), w) === 1)
    if (!here.length) return
    const word = pick(here)
    const kinds = ['type', 'type', 'type', 'remove', 'enter', 'join', 'indent', 'kind', 'bold', ...(Layout === TextClient ? ['mention', 'mention'] : [])]
    const kind = pick(kinds)
    if (kind === 'type') { const u = String.fromCharCode(0x4e00 + n++), w = `${u}${n}${u}`; // no shared letters at the ends, so a comparison of texts cannot shift the word
      typed.add(w); c.typeAfter(word, ` ${w}`) }
    else if (kind === 'mention') { const u = String.fromCharCode(0x4e00 + n++), w = `${u}${n}${u}`; typed.add(w); c.mention(word, w) }
    else if (kind === 'remove') { removed.add(word); c.remove(word) }
    else if (kind === 'enter') c.enter(word)
    else if (kind === 'join') { if (c.block(word).pos > 0) c.join(word) }
    else if (kind === 'indent') c.indent(word)
    else if (kind === 'kind') c.setAttrs(word, () => ({ kind: pick(['text', 'heading', 'bullet', 'check']) }))
    else c.select(word).toggleBold()
  }
  const sync = (c) => {
    c.flush()
    server.push(...c.rows.slice(had.get(c)))
    for (const row of c.rows) got.get(c).add(row)
    had.set(c, c.rows.length)
    for (const row of server) if (!got.get(c).has(row)) { got.get(c).add(row); c.receive(row) }
  }
  for (let step = 0; step < 60; step++) {
    const c = pick(clients)
    edit(c)
    if (next() < 0.5) c.flush()
    if (next() < 0.15) sync(pick(clients))
    if (next() < 0.05) compactNow()
  }
  for (let i = 0; i < 4; i++) clients.forEach(sync)
  for (const c of clients) views.push(...c.views)
  compactNow()
  const stored = server
  const text = clients[0].text()
  const report = { layout: Layout.layout, how, seed, problems: [] }
  if (clients.some((c) => c.json() !== clients[0].json()) || (await jsonOf(Layout, stored)) !== clients[0].json()) report.problems.push(`documents differ: ${[...clients.map((c) => c.json()), await jsonOf(Layout, stored), await jsonOf(Layout, [...s.rows, ...clients.flatMap((c) => c.rows)])].join('\n')}`)
  // Doubled text can come back after a deletion, so only words nobody removed count as lost.
  const kept = [...typed].filter((w) => !removed.has(w))
  report.lost = kept.filter((w) => count(text, w) === 0)
  report.doubled = [...typed].filter((w) => count(text, w) > 1)
  report.undeleted = [...removed].filter((w) => count(text, w) > 0)
  const everything = everTyped(history).join('\n')
  const missing = [...typed].filter((w) => !everything.includes(w))
  if (missing.length) report.problems.push(`not in history: ${missing}`)
  const found = aside
  report.undetected = report.lost.filter((w) => !found.includes(w))
  report.falseAlarms = [...typed].filter((w) => found.includes(w) && count(text, w) > 0)
  let bad = 0
  for (const { snapshot, json } of views) if ((await jsonOf(Layout, [encode(Y.encodeStateAsUpdate(asSeen(history, snapshot)))])) !== json) bad++
  if (bad) report.problems.push(`${bad} of ${views.length} views cannot be rebuilt`)
  report.views = views.length
  results.fuzz.push(report)
  ;[s, ...clients].forEach((c) => c.close())
}

// --- what it costs ---------------------------------------------------------
/** The 1,000 keys of stack.mjs, a row for every 3; then, for `rewritten`, all of it deleted and typed again, four times over. */
async function sizes(Layout) {
  const c = new Layout('writer'); await sleep(0)
  c.seed([{ text: '' }]); c.flush()
  const prose = 'Offline editing has to survive a train tunnel and still merge cleanly afterwards. '
  const session = () => {
    for (let i = 0, at = 0; i < 1000; i++) {
      const { state, view } = c.editor
      const end = state.doc.content.size - 1
      if (i % 100 === 99) view.dispatch(state.tr.split(end))
      else if (i % 20 === 19) view.dispatch(state.tr.delete(end - 1, end))
      else c.type(end, prose[at++ % prose.length])
      if (i % 3 === 2) c.flush()
    }
    c.flush()
  }
  const measure = () => ({
    rows: c.rows.length, rowChars: chars(c.rows), ...Object.fromEntries(Object.entries(compact).map(([how, squash]) => [how, squash(c.rows).length])),
    kept: compact.keep([compact.merge(c.rows)]).length,
    snapshotForEveryRow: c.views.reduce((n, v) => n + encode(v.snapshot).length, 0), lastSnapshot: encode(c.views.at(-1).snapshot).length,
  })
  session()
  const once = measure()
  for (let i = 0; i < 4; i++) { c.editor.commands.setContent(Layout === Client ? '<p></p>' : { type: 'doc', content: [{ type: 'line' }] }); c.flush(); session() }
  results.sizes[Layout.layout] = { once, rewritten: measure() }
  c.close()
}

for (const Layout of layouts) for (const s of scenarios) if ((!s.flat || Layout !== Client) && (!s.mention || Layout === TextClient)) await tryCase(Layout, s)
const FUZZ = Number(process.env.FUZZ ?? 500)
for (const Layout of [FlatClient, TextClient]) for (const how of ['merge', 'keep', 'two'])
  for (let seed = 1; seed <= FUZZ; seed++)
    try { await fuzz(Layout, seed, how) } catch (e) { results.crashes.push({ layout: Layout.layout, how, seed, error: e.message, at: e.stack.split('\n').find((l) => l.includes('y-tiptap') || l.includes('client.mjs'))?.replace(/.*\((.*node_modules\/)?/, '') }) }
for (const Layout of layouts) await sizes(Layout)
{ // Mixing a compacted row without deleted text into history: does the order matter?
  const c = new Client('order'); await sleep(0)
  c.seed(PLAIN); c.flush(); c.remove('charlie'); c.flush()
  const [full, dropped] = [compact.keep(c.rows), compact.drop(c.rows)]
  const has = (rows) => everTyped([compact.keep(rows)]).join().includes('charlie')
  results.order = { 'history first': has([full, dropped]), 'history second': has([dropped, full]) }
  c.close()
}

let failed = 0
for (const { layout } of layouts) {
  const cases = results.cases.filter((c) => c.layout === layout)
  console.log(`\n${layout}: ${cases.length} cases, ${cases.filter((c) => c.reallyLost.length).length} lose text`)
  for (const how of Object.keys(compact)) {
    const bad = cases.filter((c) => c[how].length)
    console.log(`  ${how}: ${bad.length} with problems`)
    for (const c of bad) console.log(`     ${c.name}: ${c[how].join('; ')}`)
    if (how === 'merge') failed += bad.length
  }
  for (const c of cases.filter((c) => c.lost.length)) console.log(`  found in "${c.name}": ${JSON.stringify(c.lost)}`)
}
for (const { layout } of [FlatClient, TextClient]) for (const how of ['merge', 'keep', 'two']) {
  const runs = results.fuzz.filter((f) => f.layout === layout && f.how === how)
  const sum = (key) => runs.reduce((n, r) => n + (r[key].length ?? r[key]), 0)
  results.random.push({ layout, how, runs: runs.length, exceptions: results.crashes.filter((c) => c.layout === layout && c.how === how).length,
    ...Object.fromEntries(['views', 'lost', 'doubled', 'undeleted', 'undetected', 'falseAlarms'].map((key) => [key, sum(key)])),
    withProblems: runs.filter((r) => r.problems.length).map(({ seed, problems }) => ({ seed, problems })) })
  console.log(`\nrandom ${layout}, ${how}: ${runs.length} runs, ${sum('views')} views; words lost ${sum('lost')}, doubled ${sum('doubled')}, undeleted ${sum('undeleted')}; lost and not noticed ${sum('undetected')}, false alarms ${sum('falseAlarms')}`)
  const crashed = results.crashes.filter((c) => c.layout === layout && c.how === how)
  if (crashed.length) console.log(`  ${crashed.length} more runs ended in an exception, the first at seed ${crashed[0].seed}: ${crashed[0].error} at ${crashed[0].at}`)
  for (const r of runs.filter((r) => r.problems.length).slice(0, 5)) console.log(`  seed ${r.seed}: ${r.problems}`)
  failed += runs.filter((r) => r.problems.length || r.undetected.length).length
}
console.log('deleted word still in history:', results.order)
console.log(JSON.stringify(results.sizes))
mkdirSync(new URL('../results/', import.meta.url), { recursive: true })
delete results.fuzz // thousands of runs; `random` sums them up
writeFileSync(new URL('../results/history.json', import.meta.url), JSON.stringify(results, null, 1) + '\n')
process.exit(failed ? 1 : 0)
