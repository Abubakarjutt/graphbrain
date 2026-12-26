// Undo by several people of deletions they made without seeing each other. Usage: npm run undos
import { mkdirSync, writeFileSync } from 'node:fs'
import { TextClient, Y, encode, sleep } from './client.mjs'
import { decode } from './client.mjs'
import { compact, everTyped, lost } from './find.mjs'
import { mentionsIn } from './objects.mjs'

const PLAIN = [{ text: 'alpha bravo charlie delta echo foxtrot' }, { text: 'golf hotel india' }]
const WORDS = PLAIN.flatMap((l) => l.text.split(' '))
const count = (text, word) => text.split(word).length - 1
const results = { cases: [], random: [], costs: {} }
const tick = () => sleep(0)

/** People with a document each. `server` has the rows, `got` which of them each person has. */
class Group {
  server = []
  mentions = new Set() // of the task, as the server keeps them: it adds those of each row
  told = [] // whom it notified
  constructor(people, seen) { this.people = people; this.got = seen }
  static async open(lines, names, id = () => undefined) {
    const seed = new TextClient('seed', { id: id() }); await tick(); seed.seed(lines); seed.flush()
    const g = new Group([], new Map()); g.id = id
    g.server = [...seed.rows]; seed.close()
    g.mentions = new Set(g.server.flatMap((row) => mentionsIn(decode(row))))
    for (const name of names) await g.add(name)
    return g
  }
  async add(name) {
    const c = new TextClient(name, { rows: this.server, id: this.id() }); await tick()
    c.sent = 0; this.people.push(c); this.got.set(c, new Set(this.server)); this[name] = c
    return c
  }
  /** Closes the page and opens it again from the rows on the server. */
  async reload(name) {
    const c = this[name]; this.send(c)
    this.people.splice(this.people.indexOf(c), 1); c.close()
    return this.add(name)
  }
  send(c) { c.flush(); for (const row of c.rows.slice(c.sent)) { this.server.push(row); this.got.get(c).add(row); for (const id of mentionsIn(decode(row))) if (!this.mentions.has(id)) { this.mentions.add(id); this.told.push(id) } } c.sent = c.rows.length }
  receive(c) { for (const row of this.server) if (!this.got.get(c).has(row)) { this.got.get(c).add(row); c.receive(row) } }
  sync(...names) { const who = names.length ? names.map((n) => this[n]) : this.people; for (let i = 0; i < 3; i++) for (const c of who) { this.send(c); this.receive(c) } }
  /** As the server does: one row without deleted text for the devices, and history with it. */
  compact() { this.history = compact.keep([...(this.history ? [this.history] : []), ...this.server.filter((r) => r !== this.device)]); this.server = [this.device = compact.drop(this.server)] }
  async undo(...names) { for (const n of names) { this[n].editor.commands.undo(); await tick() } }
  async redo(...names) { for (const n of names) { this[n].editor.commands.redo(); await tick() } }
  /** All the same, also for somebody who opens it now, or gets the rows in another order; and nobody wrote because of that. */
  async problems(shuffle = (x) => [...x].reverse()) {
    this.sync(); await tick()
    const bad = []
    const want = this.people[0].json()
    for (const c of this.people) {
      if (c.json() !== want) bad.push(`${c.name} differs: ${c.shape()} / ${this.people[0].shape()}`)
      if (!c.binding.drawn().doc.eq(c.editor.state.doc)) bad.push(`${c.name}: editor and Yjs differ`)
    }
    for (const rows of [this.server, shuffle(this.server)]) {
      const v = new TextClient('viewer', { rows: [] }); await tick()
      for (const row of rows) v.receive(row)
      if (!v.binding.drawn().doc.eq(v.editor.state.doc)) bad.push('a new reader: editor and Yjs differ')
      if (v.json() !== want) bad.push(`a new reader sees ${v.shape()}, not ${this.people[0].shape()}`)
      v.close()
      const w = new TextClient('viewer', { rows }); await tick()
      if (w.json() !== want) bad.push(`somebody who opens it sees ${w.shape()}`)
      w.close()
    }
    const one = new TextClient('viewer', { rows: [compact.drop(this.server)] }); await tick()
    if (one.json() !== want) bad.push(`after compaction: ${one.shape()}`)
    one.close()
    return bad
  }
  close() { for (const c of this.people) c.close() }
}
const step = (c) => c.binding.undo.stopCapturing()

async function test(name, { lines = PLAIN, names = ['A', 'B'], want, shape }, run) {
  if (process.env.SEED) return
  const g = await Group.open(lines, names)
  const bad = []
  try {
    const is = (what, got, right) => { if (JSON.stringify(got) !== JSON.stringify(right)) bad.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(right)}`) }
    await run(g, is)
    bad.push(...await g.problems())
    if (want !== undefined) is('text', g.people[0].text(), Array.isArray(want) ? want.join('\n') : want)
    if (shape) is('shape', g.people[0].shape(), shape)
  } catch (e) { bad.push(e.stack.split('\n').slice(0, 5).join(' ')) }
  results.cases.push({ name, pass: !bad.length, problems: bad, result: g.people[0].shape() })
  console.log(`${bad.length ? 'FAIL' : 'PASS'} ${name}`)
  for (const b of bad) console.log(`     ${b.slice(0, 700)}`)
  g.close()
}

const all = PLAIN.map((l) => l.text)
const remove = (...ranges) => (g) => { for (const [who, from, to] of ranges) { step(g[who]); g[who].remove(from, to) } }
/** Everybody deletes unseen, then undoes: before the deletions are synced, between, or one after the other. */
async function everyWay(name, options, edit, extra = async () => {}) {
  const names = options.names ?? ['A', 'B']
  const orders = names.length === 2 ? [names, [...names].reverse()] : [names, [...names].reverse(), [names[1], names[2], names[0]]]
  for (const order of orders) {
    const o = names.length > 2 || order !== names ? ` (${order.join(', ')})` : ''
    await test(`${name}: both undo before anything syncs${o}`, options, async (g, is) => { edit(g); await g.undo(...order); await extra(g, is) })
    await test(`${name}: deletions synced, undos unseen${o}`, options, async (g, is) => { edit(g); g.sync(); await g.undo(...order); await extra(g, is) })
    await test(`${name}: undos one after the other${o}`, options, async (g, is) => { edit(g); g.sync(); for (const n of order) { await g.undo(n); g.sync() } await extra(g, is) })
    await test(`${name}: one undoes offline, the other online${o}`, options, async (g, is) => { edit(g); await g.undo(order[0]); g.sync(...order.slice(1)); await g.undo(...order.slice(1)); await extra(g, is) })
    await test(`${name}: compacted between${o}`, options, async (g, is) => { edit(g); g.sync(); g.compact(); await g.undo(order[0]); g.sync(); g.compact(); await g.undo(...order.slice(1)); g.sync(); g.compact(); await extra(g, is) })
  }
}

await everyWay('the same word', { want: all }, remove(['A', 'charlie'], ['B', 'charlie']))
await everyWay('overlapping', { want: all }, remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']))
await everyWay('one inside the other', { want: all }, remove(['A', 'bravo', 'echo'], ['B', 'charlie']))
await everyWay('the same start', { want: all }, remove(['A', 'bravo', 'echo'], ['B', 'bravo', 'charlie']))
await everyWay('across lines', { want: all }, remove(['A', 'echo', 'golf'], ['B', 'foxtrot', 'hotel']))
await everyWay('three people, overlapping', { names: ['A', 'B', 'C'], want: all }, remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'hotel'], ['C', 'delta', 'echo']))
await everyWay('three people, nested', { names: ['A', 'B', 'C'], want: all }, remove(['A', 'alpha', 'india'], ['B', 'bravo', 'golf'], ['C', 'delta']))
await everyWay('in two steps against one', { want: all }, (g) => { remove(['A', 'bravo'], ['A', 'delta'], ['B', 'alpha', 'echo'])(g) }, async (g) => { await g.undo('A') })
const KINDS = [{ kind: 'heading', text: 'alpha bravo' }, { kind: 'check', checked: true, indent: 1, text: 'charlie delta' }, { kind: 'code', text: 'echo' }, { kind: 'bullet', text: 'foxtrot' }]
const SHAPE = 'h(alpha bravo) >[x](charlie delta) code(echo) li(foxtrot)'
await everyWay('lines of four kinds', { lines: KINDS, shape: SHAPE }, remove(['A', 'bravo', 'echo'], ['B', 'delta', 'foxtrot']))
await everyWay('a join of two kinds', { lines: KINDS, shape: SHAPE }, (g) => { for (const c of g.people) { step(c); c.join('charlie') } })
await everyWay('a line deleted whole', { lines: KINDS, shape: SHAPE }, (g) => { for (const c of g.people) { step(c); c.removeBlock('charlie') } })
const bold = (g) => { g.A.select('bravo', 'charlie').toggleBold(); g.A.select('charlie', 'delta').toggleItalic(); g.A.select('echo').setLink({ href: 'https://example.com' }); g.sync() }
await everyWay('bold, italic and a link', { shape: 'p(alpha <bold:bravo ><bold+italic:charlie><italic: delta> <link:echo> foxtrot) p(golf hotel india)' }, (g) => { bold(g); remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo'])(g) })

// Mentions: a character like any other for all of this.
const NAMED = [{ text: 'alpha bravo @Ann charlie delta' }, { kind: 'check', text: '@Bob echo' }]
const NAMES = 'p(alpha bravo [@Ann] charlie delta) [ ]([@Bob] echo)'
const quiet = async (g, is) => { g.sync(); is('told', g.told, []) }
await everyWay('the same mention', { lines: NAMED, shape: NAMES }, remove(['A', '@Ann'], ['B', '@Ann']), quiet)
await everyWay('a mention, and a range with it', { lines: NAMED, shape: NAMES }, remove(['A', '@Ann'], ['B', 'bravo', 'charlie']), quiet)
await everyWay('ranges that share only a mention', { lines: NAMED, shape: NAMES }, remove(['A', 'bravo', '@Ann'], ['B', '@Ann', 'charlie']), quiet)
await everyWay('across lines, with two mentions', { lines: NAMED, shape: NAMES }, remove(['A', '@Ann', '@Bob'], ['B', 'delta', 'echo']), quiet)
await everyWay('three people, one mention', { lines: NAMED, shape: NAMES, names: ['A', 'B', 'C'] }, remove(['A', '@Ann'], ['B', 'bravo', '@Ann'], ['C', '@Ann', '@Bob']), quiet)
await everyWay('a join before a mention', { lines: NAMED, shape: NAMES }, (g) => { for (const c of g.people) { step(c); c.join('@Bob') } }, quiet)
await everyWay('a bold mention', { lines: NAMED, shape: NAMES.replace('bravo [@Ann]', '<bold:bravo ><bold:[@Ann]>') }, (g) => { g.A.select('bravo', '@Ann').toggleBold(); g.sync(); remove(['A', '@Ann'], ['B', 'bravo', 'charlie'])(g) }, quiet)
await everyWay('a mention, then redo and undo again by both', { lines: NAMED, shape: NAMES }, remove(['A', '@Ann'], ['B', 'bravo', 'charlie']), async (g, is) => { for (let i = 0; i < 3; i++) { await g.redo('A', 'B'); if (i % 2) g.sync(); await g.undo('A', 'B'); g.sync() } await quiet(g, is) })
await everyWay('a mention made by A, deleted by both', { lines: NAMED, shape: NAMES.replace('delta', 'delta [@Zoe]') }, (g) => { g.A.mention('delta', 'Zoe'); g.sync(); g.A.binding.undo.clear(); remove(['A', '@Zoe'], ['B', 'delta', '@Zoe'])(g) }, async (g, is) => { g.sync(); is('told', g.told, ['id-Zoe']) })
await test('a mention taken out before its row is sent: nobody is told', { lines: NAMED, shape: NAMES }, async (g, is) => { g.A.mention('delta', 'Zoe'); g.A.remove(' @Zoe'); await quiet(g, is) })
await test('the same, and it comes back with undo in a later row: now that person is told', { lines: NAMED }, async (g, is) => { step(g.A); g.A.mention('delta', 'Zoe'); step(g.A); g.A.remove(' @Zoe'); g.sync(); is('told', g.told, []); await g.undo('A'); g.sync(); is('told', g.told, ['id-Zoe']) })
await test('history: a deleted mention is found, and nothing counts as lost', { lines: NAMED }, async (g, is) => { remove(['A', '@Ann'])(g); g.sync(); is('lost', lost(g.server), []); g.compact(); is('found', everTyped([g.history]).join('\n').includes('@Ann'), true) })

// Redo, and undo again.
// If B had brought the word back already, A's undo changed nothing, and there is nothing for A to redo.
await everyWay('then one redoes', {}, remove(['A', 'charlie'], ['B', 'charlie']), async (g, is) => {
  g.sync()
  const did = g.A.binding.undo.canRedo()
  await g.redo('A'); g.sync()
  is('charlie', count(g.A.text(), 'charlie'), did ? 0 : 1)
  if (did) { await g.undo('A'); g.sync(); is('undone again', g.A.text(), all.join('\n')) }
  return did
})
await everyWay('then the other redoes', { want: ['alpha bravo  delta echo foxtrot', all[1]] }, remove(['A', 'charlie'], ['B', 'charlie']), async (g) => {
  g.sync(); await g.redo('B')
  // B's undo did nothing if A had brought the word back already. Then there is nothing to redo.
  if (g.B.text().includes('charlie')) { await g.redo('A') }
})
await everyWay('then both redo and undo again, unseen, three times', { want: all }, remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']), async (g) => {
  for (let i = 0; i < 3; i++) { await g.redo('A', 'B'); if (i % 2) g.sync(); await g.undo('A', 'B'); if (i < 2) g.sync() }
})
// Reload: a new session has no steps to undo, but must know which characters are copies.
await everyWay('then reloaded, deleted again by both, undone again', { want: all }, remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']), async (g) => {
  g.sync(); await g.reload('A'); remove(['A', 'charlie'], ['B', 'bravo', 'charlie'])(g); await g.undo('A', 'B')
})
await everyWay('then compacted, all reloaded, deleted again by both, undone again', { want: all }, remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']), async (g) => {
  g.sync(); g.compact(); await g.reload('A'); await g.reload('B'); remove(['A', 'charlie'], ['B', 'bravo', 'charlie'])(g); await g.undo('A', 'B')
})

// Only one's own, and nothing of anybody else's.
await test('only one of two undoes: the word is back once', { want: all }, async (g) => { remove(['A', 'charlie'], ['B', 'charlie'])(g); g.sync(); await g.undo('A') })
await test('what a third person typed in the restored word survives when the other undo arrives', { names: ['A', 'B', 'C'] }, async (g, is) => {
  remove(['A', 'bravo', 'delta'], ['B', 'charlie'])(g); g.sync(); await g.undo('B') // offline
  await g.undo('A'); g.sync('A', 'C'); g.C.typeAfter('char', 'ZULU'); g.C.typeAfter('delta', ' YANKEE'); g.sync('A', 'C'); g.sync()
  const text = g.A.text()
  for (const w of ['ZULU', 'YANKEE', 'bravo', 'delta', 'char', 'lie']) is(w, count(text, w), 1)
})
await test('the same, with the copies of the other person kept', { names: ['A', 'B', 'C'] }, async (g, is) => {
  remove(['A', 'charlie'], ['B', 'bravo', 'delta'])(g); g.sync(); await g.undo('B')
  await g.undo('A'); g.sync('A', 'C'); g.C.typeAfter('char', 'ZULU'); g.sync('A', 'C'); g.sync()
  for (const w of ['ZULU', 'bravo', 'delta', 'char', 'lie']) is(w, count(g.A.text(), w), 1)
})
for (const [who, from, to] of [['B', 'charlie', 'charlie'], ['B', 'bravo', 'delta']])
  await test(`a third person ticks and indents a restored line, then the other undo (${from} to ${to}) arrives`, { names: ['A', 'B', 'C'], lines: [{ kind: 'check', text: 'alpha' }, { kind: 'check', text: 'bravo' }, { kind: 'check', text: 'charlie' }, { kind: 'check', text: 'delta' }],
    shape: '[ ](alpha) [ ](bravo) >[x](charlie) [ ](delta)' }, async (g) => {
    step(g.A); g.A.removeBlock('charlie'); if (from === to) g.B.removeBlock('charlie'); else remove([who, from, to])(g)
    g.sync(); await g.undo('B'); await g.undo('A'); g.sync('A', 'C'); g.C.tick('charlie'); g.C.indent('charlie'); g.sync('A', 'C'); g.sync()
  })
await test('a third person deletes the restored word; the late undo does not bring it back twice', { names: ['A', 'B', 'C'] }, async (g, is) => {
  remove(['A', 'charlie'], ['B', 'charlie'])(g); g.sync(); await g.undo('B'); await g.undo('A'); g.sync('A', 'C'); step(g.C); g.C.remove('charlie'); g.sync()
  is('at most once', count(g.A.text(), 'charlie') <= 1, true)
  await g.undo('C'); g.sync()
  is('after C undoes it', count(g.A.text(), 'charlie'), 1)
})
await test('A typed, B deleted it and undid that: A undoes the typing', { want: all }, async (g) => {
  step(g.A); g.A.typeAfter('bravo', ' zulu'); g.sync(); step(g.B); g.B.remove(' zulu'); g.sync(); await g.undo('B'); g.sync(); await g.undo('A')
})
await test('undo leaves what somebody else typed in the deleted range', {}, async (g, is) => {
  g.B.typeAfter('charlie', ' zulu'); remove(['A', 'bravo', 'delta'])(g); g.sync(); await g.undo('A'); g.sync()
  for (const w of [...WORDS, 'zulu']) is(w, count(g.B.text(), w), 1)
})
await test('one undoes a heading that both made, then the other', { shape: 'p(alpha bravo charlie delta echo foxtrot) p(golf hotel india)' }, async (g) => { for (const c of g.people) { step(c); c.toHeading('alpha') } g.sync(); await g.undo('A'); g.sync(); await g.undo('B') })
await test('undo does not take back a change of kind that somebody made later', { shape: 'p(alpha bravo charlie delta echo foxtrot) li(golf hotel india)' }, async (g) => { step(g.A); g.A.toHeading('golf'); g.sync(); g.B.toList('golf'); g.sync(); await g.undo('A') })
await test('somebody empties the description while another has all of it selected: that one writes nothing, and undo brings the heading back', { lines: [{ kind: 'heading', text: 'alpha bravo' }], shape: 'h(alpha bravo)' }, async (g, is) => {
  g.A.select('alpha', 'bravo'); step(g.B); g.B.caretAfter('bravo'); g.B.editor.view.dispatch(g.B.editor.state.tr.delete(1, 12))
  const wrote = g.A.rows.length
  g.sync(); is('kind', [g.A.shape(), g.B.shape()], ['h()', 'h()']); is('rows A wrote', g.A.rows.length, wrote); await g.undo('B')
})
await test('history: nothing counts as lost, and all text is found', {}, async (g, is) => {
  remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo'])(g); g.sync(); await g.undo('A', 'B'); g.sync()
  is('lost before compaction', lost(g.server), []); g.compact(); is('lost after', lost([g.history]), [])
  is('all found', WORDS.filter((w) => !everTyped([g.history]).join('\n').includes(w)), [])
})

// --- random ------------------------------------------------------------------------
function random(seed) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
/** Mostly deletions, undo and redo, on little text, so that they meet. What each person does is followed on their own screen. */
async function fuzz(seed, people) {
  const next = random(seed), int = (n) => Math.floor(next() * n), of = (list) => list[int(list.length)]
  let n = 0
  const word = () => { const u = String.fromCodePoint(0x4e00 + n++); return `${u}${n}${u}` }
  const seedWords = Array.from({ length: 12 }, word)
  const lines = [0, 1, 2].map((i) => ({ kind: of(['text', 'check', 'bullet', 'heading']), text: seedWords.slice(i * 4, i * 4 + 4).map((w, j) => (j === 1 ? `@${w}` : w)).join(' ') }))
  const names = ['A', 'B', 'C', 'D'].slice(0, people)
  const g = await Group.open(lines, names, () => 1 + int(1e9)) // so that a run can be repeated
  const typedBy = new Map(seedWords.map((w) => [w, 'seed']))
  const state = new Map() // word -> person -> 'removed' or 'restored', the last that person did on their own screen
  const ever = new Map(names.map((x) => [x, new Set()])) // what each person's edits removed
  const bad = [], log = []
  const present = (c) => { const t = c.text(); return new Set([...typedBy.keys()].filter((w) => t.includes(w))) }
  const runs = [], made = []
  try {
    for (let i = 0; i < 50; i++) {
      const name = of(names), c = g[name]
      const before = present(c), here = [...before]
      const kind = of(['remove', 'remove', 'remove', 'undo', 'undo', 'undo', 'redo', 'redo', 'type', 'enter', 'join', 'kind', 'bold', 'mention', 'mention'])
      log.push(`${name} ${kind}`)
      if (next() < 0.7 && !['undo', 'redo'].includes(kind)) step(c)
      if (kind === 'undo' || kind === 'redo') { c.editor.commands[kind](); await tick() }
      else if (here.length) {
        const w = of(here)
        if (kind === 'type') { const x = [word(), word()]; for (const y of x) typedBy.set(y, name); runs.push(x); c.typeAfter(w, ` ${x.join(' ')}`) }
        else if (kind === 'mention') { const x = word(); typedBy.set(x, name); made.push(x); c.mention(w, x) }
        else if (kind === 'remove') { const t = c.text(); const order = here.sort((a, b) => t.indexOf(a) - t.indexOf(b)); const from = int(order.length); c.remove(order[from], order[Math.min(order.length - 1, from + int(5))]) }
        else if (kind === 'enter') c.enter(w)
        else if (kind === 'join') { if (c.block(w).pos > 0) c.join(w) }
        else if (kind === 'kind') c.setAttrs(w, () => ({ kind: of(['text', 'heading', 'bullet', 'check']) }))
        else c.select(w).toggleBold()
      }
      const after = present(c)
      const gone = [...before].filter((w) => !after.has(w)), came = [...after].filter((w) => !before.has(w))
      for (const [w, what] of [...gone.map((w) => [w, 'removed']), ...came.map((w) => [w, 'restored'])]) { if (!state.has(w)) state.set(w, new Map()); state.get(w).set(name, what) }
      if (kind === 'undo') { const others = gone.filter((w) => typedBy.get(w) !== name && !ever.get(name).has(w)); if (others.length) bad.push(`step ${i}: undo removed somebody else's ${others}`) }
      if (kind === 'redo') { const others = gone.filter((w) => !ever.get(name).has(w)); if (others.length) bad.push(`step ${i}: redo removed ${others}, which ${name} had not`) }
      if (kind === 'undo' || kind === 'redo') { const others = came.filter((w) => !ever.get(name).has(w)); if (others.length) bad.push(`step ${i}: ${kind} brought back ${others}, which ${name} had not removed`) }
      for (const w of gone) ever.get(name).add(w)
      for (const w of after) if (count(c.text(), w) > 1) bad.push(`step ${i}: ${name} sees ${w} twice`)
      if (next() < 0.25) { g.send(c); if (next() < 0.8) g.receive(c) }
      if (next() < 0.04) g.compact()
      if (next() < 0.03) { await g.reload(name); log.push(`${name} reloads`) }
    }
    const mix = (rows) => { const out = [...rows]; for (let i = out.length - 1; i > 0; i--) { const j = int(i + 1); [out[i], out[j]] = [out[j], out[i]] } return out }
    bad.push(...await g.problems(mix))
    const text = g.people[0].text()
    // Who is in the text was told once, whoever deleted the mention and undid that; those there from the start never.
    const told = (w) => g.told.filter((id) => id === `id-${w}`).length
    for (const x of made) if (told(x) > 1 || (!told(x) && text.includes(x))) bad.push(`${x} was told ${told(x)} times`)
    for (const w of seedWords) if (told(w)) bad.push(`mentioned from the start, but told again: ${w}`)
    const report = { seed, people, bad, log, doubled: [], lost: [], undone: [], order: 0 }
    for (const w of typedBy.keys()) {
      const k = count(text, w)
      if (k > 1) report.doubled.push(w)
      const did = [...(state.get(w)?.values() ?? [])]
      if (!k && !did.includes('removed') ) (did.length ? report.undone : report.lost).push(w)
    }
    const there = seedWords.filter((w) => text.includes(w)).map((w) => text.indexOf(w))
    if (there.some((x, i) => i && x < there[i - 1])) report.order = 1
    for (const [x, y] of runs) if (text.includes(x) && text.includes(y) && text.indexOf(x) > text.indexOf(y)) report.order = 1
    g.compact(); const history = everTyped([g.history]).join('\n')
    const missing = [...typedBy.keys()].filter((w) => !history.includes(w)); if (missing.length) bad.push(`not in history: ${missing}`)
    report.text = text
    return report
  } catch (e) { return { seed, people, bad: [...bad, e.stack.split('\n').slice(0, 6).join(' ')], log, doubled: [], lost: [], undone: [], order: 0 } } finally { g.close() }
}
const RUNS = Number(process.env.RUNS ?? 1000)
if (process.env.SEED) { const r = await fuzz(Number(process.env.SEED), Number(process.env.PEOPLE ?? 2)); console.log(r.log.map((l, i) => `${i} ${l}`).join(', ')); console.log(r.bad.join('\n').slice(0, 3000), r.text); process.exit() }
let failed = 0
for (const people of [2, 3, 4]) {
  const runs = []
  for (let seed = 1; seed <= RUNS; seed++) runs.push(await fuzz(seed, people))
  const sum = (key) => runs.reduce((n, r) => n + (r[key].length ?? r[key]), 0)
  const wrong = runs.filter((r) => r.bad.length || r.doubled.length || r.lost.length || r.undone.length || r.order)
  const out = { people, runs: runs.length, doubled: sum('doubled'), lost: sum('lost'), undoneButMissing: sum('undone'), wrongOrder: sum('order'), otherProblems: runs.filter((r) => r.bad.length).length, seeds: wrong.map((r) => r.seed).slice(0, 30) }
  results.random.push({ ...out, examples: wrong.slice(0, 5) })
  failed += wrong.length
  console.log(`${wrong.length ? 'FAIL' : 'PASS'} random ${JSON.stringify(out)}`)
  for (const r of wrong.slice(0, 4)) console.log(`     seed ${r.seed}: ${JSON.stringify({ doubled: r.doubled, lost: r.lost, undone: r.undone, order: r.order, text: r.text })} ${r.bad.slice(0, 2).join('; ').slice(0, 900)}\n       ${r.log.join(', ').slice(-400)}`)
}

// --- cost ----------------------------------------------------------------------------
{
  const chars = (rows) => rows.reduce((n, r) => n + r.length, 0)
  const measure = async (lines, edit) => {
    const g = await Group.open(lines, ['A', 'B'])
    const out = {}
    edit(g); g.sync(); out.deletionRow = g.A.rows.at(-1).length
    const { Copies } = await import('./copies.mjs')
    const t = performance.now(); await g.undo('A'); out.undoMs = Math.round(performance.now() - t)
    g.A.flush(); out.undoRow = g.A.rows.at(-1).length
    out.entries = g.A.doc.getMap('copies').size
    // What of that is the map, which Yjs alone would not have.
    const map = new Y.Doc(); map.clientID = g.A.doc.clientID
    map.transact(() => { for (const [key, value] of g.A.doc.getMap('copies').entries()) map.getMap('copies').set(key, value) })
    out.ofThatTheMap = encode(Y.encodeStateAsUpdate(map)).length
    await g.undo('B'); const u = performance.now(); g.sync(); out.syncMs = Math.round(performance.now() - u)
    out.device = compact.drop(g.server).length; out.history = compact.keep(g.server).length; out.rows = chars(g.server)
    g.close(); return out
  }
  results.costs.word = await measure(PLAIN, remove(['A', 'charlie'], ['B', 'charlie']))
  const long = Array.from({ length: 1000 }, (_, i) => ({ kind: 'bullet', text: `w${i}x offline editing has to survive a train tunnel and still merge cleanly afterwards` }))
  results.costs['1,000 lines'] = await measure(long, (g) => { for (const c of g.people) { step(c); c.editor.commands.selectAll(); c.editor.commands.deleteSelection() } })
  console.log(JSON.stringify(results.costs, null, 1))
}
mkdirSync(new URL('../results/', import.meta.url), { recursive: true })
writeFileSync(new URL('../results/undos.json', import.meta.url), JSON.stringify(results, null, 1) + '\n')
const wrong = results.cases.filter((c) => !c.pass)
console.log(`\n${results.cases.length - wrong.length} cases passed, ${wrong.length} failed; ${failed} random runs failed`)
process.exit(wrong.length || failed ? 1 : 0)
