// The binding in real, headless browsers with real keys. Usage: npm run browser [-- <part of a group's name>]
// Every person has a page of their own. Rows are carried between them here, when a test says so.
import { mkdirSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'
import { chromium, webkit } from 'playwright'

const only = process.argv[2]
const RUNS = Number(process.env.RUNS ?? 100)
const bundle = await build({ entryPoints: [new URL('./browser/page.mjs', import.meta.url).pathname], bundle: true, write: false, format: 'iife', target: 'es2022' })
const HTML = `<!doctype html><meta charset="utf-8"><style>
#editor .ProseMirror { white-space: pre-wrap; font: 16px/24px sans-serif; width: 700px; outline: none }
#editor div[data-kind] { display: flex } #editor p { margin: 0; flex: 1; min-height: 24px }
#editor [data-kind=code] p { font-family: monospace } </style><div id="editor"></div><script>${bundle.outputFiles[0].text.replaceAll('</script', '<\\/script')}</script>`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const L = (kind, ...texts) => texts.map((text) => ({ kind, text }))
const PLAIN = L('text', 'alpha bravo charlie delta', 'echo foxtrot golf hotel', 'india juliet')
const TASKS = L('check', 'milk', 'eggs', 'bread')
const results = []
const speed = {}
const count = (text, word) => text.split(word).length - 1

class Room {
  constructor(context, type) { this.context = context; this.type = type; this.people = []; this.rows = [] }
  static async open(browser, seed = PLAIN, n = 2, options = {}) {
    const room = new Room(await browser.newContext(), browser.browserType().name())
    for (let i = 0; i < n; i++) {
      const page = await room.context.newPage()
      page.on('pageerror', (e) => { room.crash ??= e.stack })
      await page.setContent(HTML)
      const p = { name: 'ABC'[i], page, seen: 0, key: (k) => page.keyboard.press(k), type: (t) => page.keyboard.type(t),
        do: (f, arg) => page.evaluate(f, arg), call: (name, ...args) => page.evaluate(([n, a]) => app[n](...a), [name, args]) }
      await p.do((o) => start(o), { ...options, rows: room.rows, id: options.id?.[i] })
      if (i === 0 && seed) {
        await p.do((lines) => app.editor.commands.setContent({ type: 'doc', content: lines.map(({ text, ...attrs }) => ({ type: 'line', attrs, ...(text ? { content: [{ type: 'text', text }] } : {}) })) }), seed)
        await p.do(() => app.binding.undo.clear())
        room.rows.push(await p.call('take'))
      }
      p.seen = room.rows.length
      room.people.push(p)
    }
    ;[room.a, room.b, room.c] = room.people
    if (room.type === 'chromium') for (const p of room.people) p.cdp = await room.context.newCDPSession(p.page)
    return room
  }
  /** One person sends and gets everything. */
  async sync(p) {
    const row = await p.call('take')
    const theirs = this.rows.slice(p.seen)
    if (row) this.rows.push(row)
    p.seen = this.rows.length
    if (theirs.length) await p.do((rows) => { for (const row of rows) app.receive(row) }, theirs)
  }
  /** B does something and A gets it, whatever A is in the middle of. */
  async fromB(f, arg) { await this.b.do(f, arg); await this.sync(this.b); await this.sync(this.a) }
  /** Everybody gets everything. Then all must be the same, and each page must show what Yjs has. */
  async settle() {
    for (const p of this.people) await p.page.waitForFunction(() => !app.binding.waiting)
    for (let i = 0; i < 3; i++) for (const p of this.people) await this.sync(p)
    const bad = []
    const docs = []
    for (const p of this.people) { bad.push(...(await p.call('problems')).map((x) => `${p.name}: ${x}`)); docs.push(await p.call('json')) }
    if (docs.some((d) => d !== docs[0])) bad.push(`the copies differ: ${docs.join('\n')}`)
    if (this.crash) bad.push(`exception: ${this.crash}`)
    return bad
  }
  close() { return this.context.close() }
}

let browser
/** A test returns nothing if it is right, or what is wrong. `detail` is kept with the result. */
async function test(group, name, seed, run, options = {}) {
  if (only && !group.includes(only)) return
  if (options.browsers && !options.browsers.includes(browser.browserType().name())) return
  const room = await Room.open(browser, seed, options.people ?? 2, options)
  const problems = []
  let detail
  const is = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`) }
  try { detail = await run(room, is, problems); problems.push(...await room.settle()) } catch (e) { problems.push(`stopped: ${e.message.split('\n').slice(0, 4).join(' ')}`) }
  results.push({ browser: browser.browserType().name(), group, name, pass: !problems.length, ...(options.expect ? { expect: options.expect } : {}), problems: problems.map((p) => p.slice(0, 600)), ...(detail ? { detail } : {}) })
  console.log(`${problems.length ? 'FAIL' : 'PASS'} ${browser.browserType().name()} ${group}: ${name}${detail ? ` ${JSON.stringify(detail)}` : ''}`)
  for (const p of problems.slice(0, 5)) console.log(`     ${p.slice(0, 600)}`)
  await room.close()
}
const texts = (p) => p.call('texts')
const type = (word, text) => [([w, t]) => { app.caret(w); app.editor.commands.insertContent({ type: 'text', text: t }) }, [word, text]]

// --- 1. cursor and selection -----------------------------------------------------
async function cursor() {
  const G = '1 cursor'
  const caret = async (name, f, arg, want, at = ['bravo', true]) => test(G, `cursor: ${name}`, PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', ...at)
    await room.fromB(f, arg)
    is('cursor', await a.call('where'), { before: want.before, inside: '', after: want.after, backwards: false, browserAgrees: true })
    await a.type('XY') // and the next letters go there
    const all = (await texts(a)).join('\n')
    if (!all.includes(`${want.before.slice(-5)}XY${want.after.slice(0, 5)}`)) is('typed at', all, `${want.before}XY${want.after}`)
  })
  await caret('typing before it in the line', ...type('alpha', ' zulu'), { before: 'a zulu bravo', after: ' charlie del' })
  await caret('typing behind it in the line', ...type('charlie', ' zulu'), { before: 'alpha bravo', after: ' charlie zul' })
  await caret('typing at the same place', ...type('bravo', 'zulu'), { before: 'alpha bravo', after: 'zulu charlie' })
  await caret('typing in a line above', ...type('alpha', ' zulu'), { before: 'echo foxtrot', after: ' golf hotel\n' }, ['foxtrot', true])
  await caret('Enter in front of it', () => { app.caret('alpha'); app.editor.commands.splitLine() }, null, { before: 'alpha\n bravo', after: ' charlie del' })
  await caret('Enter exactly there', () => { app.caret('bravo'); app.editor.commands.splitLine() }, null, { before: 'alpha bravo', after: '\n charlie de' })
  await caret('Enter where its line starts', () => { app.caret('echo', false); app.editor.commands.splitLine() }, null, { before: 'rlie delta\n\n', after: 'echo foxtrot' }, ['echo', false])
  await caret('its line is joined to the one before', () => { app.caret('echo', false); app.editor.commands.joinLine() }, null, { before: 'echo foxtrot', after: ' golf hotel\n' }, ['foxtrot', true])
  await caret('the text around it is deleted', () => { app.select('bravo', 'charlie'); app.editor.commands.deleteSelection() }, null, { before: 'alpha ', after: ' delta\necho ' })
  await caret('its line is deleted', () => { const [line, pos] = [app.editor.state.doc.child(0), 0]; app.editor.view.dispatch(app.editor.state.tr.delete(pos, line.nodeSize)) }, null, { before: '', after: 'echo foxtrot' })
  await caret('its line becomes a checklist item, indented', () => { app.caret('alpha'); app.editor.commands.toggleKind('check'); app.editor.commands.indentLines(1) }, null, { before: 'alpha bravo', after: ' charlie del' })
  await caret('two distant changes in one row', () => {
    app.caret('alpha'); app.editor.commands.insertContent({ type: 'text', text: ' zulu' }); app.caret('india'); app.editor.commands.insertContent({ type: 'text', text: ' yankee' })
  }, null, { before: 'echo foxtrot', after: ' golf hotel\n' }, ['foxtrot', true])

  const range = async (name, f, arg, want) => { for (const back of [false, true]) await test(G, `selection${back ? ', backwards' : ''}: ${name}`, PLAIN, async (room, is) => {
    await room.a.call('select', 'charlie', 'foxtrot', back)
    await room.fromB(f, arg)
    const { inside, backwards, browserAgrees } = await room.a.call('where')
    is('selection', { inside, backwards, browserAgrees }, { inside: want, backwards: back, browserAgrees: true })
  }) }
  const all = 'charlie delta\necho foxtrot'
  await range('typing before it', ...type('alpha', ' zulu'), all)
  await range('typing in it', ...type('delta', ' zulu'), 'charlie delta zulu\necho foxtrot')
  await range('typing right behind it', ...type('foxtrot', 'zulu'), all)
  await range('bold in it', () => { app.select('delta', 'echo'); app.editor.commands.toggleBold() }, null, all)
  await range('Enter in it', () => { app.caret('echo'); app.editor.commands.splitLine() }, null, 'charlie delta\necho\n foxtrot')
  await range('its start is deleted', () => { app.select('bravo', 'charlie'); app.editor.commands.deleteSelection() }, null, ' delta\necho foxtrot')
  await range('its lines become a list', () => { app.select('alpha', 'golf'); app.editor.commands.toggleKind('bullet') }, null, all)

  await test(G, 'typing 40 letters while somebody types at the same place', PLAIN, async (room, is) => {
    await room.a.call('caret', 'bravo'); await room.b.call('caret', 'bravo')
    const mine = 'QWERTYUIOPASDFGHJKLZ'.repeat(2)
    for (const ch of mine) { await room.a.type(ch); await room.b.type('z'); await room.sync(room.b); await room.sync(room.a) }
    await room.settle()
    const line = (await texts(room.a))[0]
    is('the word is in one piece', line.includes(mine), true)
    is('the other is there', count(line, 'z'), 40)
  })
  await test(G, 'both typing at the same time, not in turns', PLAIN, async (room, is) => {
    await room.a.call('caret', 'bravo'); await room.b.call('caret', 'echo')
    let typing = true
    const carry = (async () => { while (typing) { await room.sync(room.b); await room.sync(room.a) } })()
    await Promise.all([room.a.page.keyboard.type('X'.repeat(150), { delay: 3 }), room.b.page.keyboard.type('Y'.repeat(150), { delay: 3 })])
    typing = false; await carry
    await room.settle()
    const [one, two] = await texts(room.a)
    is('texts', [one, two], [`alpha bravo${'X'.repeat(150)} charlie delta`, `echo${'Y'.repeat(150)} foxtrot golf hotel`])
  })
  await test(G, 'bold switched on, then a remote change, then typing', PLAIN, async (room, is) => {
    await room.a.call('caret', 'juliet')
    await room.a.key('ControlOrMeta+b')
    await room.fromB(...type('alpha', ' zulu'))
    await room.a.type(' kilo')
    is('line', (await room.a.call('shape'))[2], 'text|india juliet<bold: kilo>')
  })
  await test(G, 'selecting with the mouse while a remote change arrives', PLAIN, async (room, is) => {
    const { a } = room
    const at = (word, end) => a.do(([w, e]) => { const r = app.editor.view.coordsAtPos(app.find(w, e)); return [r.left, (r.top + r.bottom) / 2] }, [word, end])
    await a.do(() => app.editor.view.focus())
    await a.page.mouse.move(...await at('bravo', false)); await a.page.mouse.down()
    await a.page.mouse.move(...await at('charlie', false), { steps: 4 })
    await room.fromB(...type('juliet', ' zulu'))
    await room.fromB(...type('delta', ' yankee'))
    await a.page.mouse.move(...await at('charlie', true), { steps: 4 }); await a.page.mouse.up()
    await sleep(50)
    const { inside, browserAgrees } = await a.call('where')
    is('selection', { inside, browserAgrees }, { inside: 'bravo charlie', browserAgrees: true })
  })
  await test(G, 'what the person looks at does not move when 20 lines come in above', L('text', ...Array.from({ length: 200 }, (_, i) => `line${i}.`)), async (room, is) => {
    const { a } = room
    await a.call('caret', 'line150.'); await a.do(() => app.editor.commands.scrollIntoView())
    const y = () => a.do(() => Math.round(app.editor.view.coordsAtPos(app.editor.state.selection.head).top))
    const before = await y()
    await room.fromB(() => { app.caret('line3.'); for (let i = 0; i < 20; i++) { app.editor.commands.splitLine(); app.editor.commands.insertContent({ type: 'text', text: `new${i}` }) } })
    await sleep(100)
    is('moved by', await y() - before, 0)
    return { visibleAt: before }
  })
}

// --- 2. undo -----------------------------------------------------------------------
async function undo() {
  const G = '2 undo'
  const Z = 'ControlOrMeta+z', R = 'ControlOrMeta+Shift+z'
  const pause = () => sleep(550) // a new step
  const step = async (name, seed, mine, theirs, undone, redone, options) => test(G, name, seed, async (room, is) => {
    const { a } = room
    await mine(room)
    if (theirs) { await room.sync(a); await room.sync(room.b); await room.fromB(...theirs) }
    await a.key(Z); await sleep(20)
    is('after undo', await a.call('shape'), undone)
    if (theirs) await room.settle()
    await a.key(R); await sleep(20)
    is('after redo', await a.call('shape'), redone)
  }, options)
  const [one, two, three] = PLAIN.map((l) => `text|${l.text}`)
  await step('typing, somebody types in the same line', PLAIN, async ({ a }) => { await a.call('caret', 'bravo'); await a.type(' mine') }, type('charlie', ' zulu'),
    ['text|alpha bravo charlie zulu delta', two, three], ['text|alpha bravo mine charlie zulu delta', two, three])
  await step('typing, somebody types inside the word', PLAIN, async ({ a }) => { await a.call('caret', 'bravo'); await a.type(' mine') }, type(' mi', 'zulu'),
    ['text|alpha bravozulu charlie delta', two, three], ['text|alpha bravo mizulune charlie delta', two, three])
  await step('a deletion, somebody types next to it', PLAIN, async ({ a }) => { await a.call('select', 'bravo', 'charlie'); await a.key('Backspace') }, type('alpha', ' zulu'),
    ['text|alpha zulu bravo charlie delta', two, three], ['text|alpha zulu  delta', two, three])
  await step('Enter, somebody types in the second half', PLAIN, async ({ a }) => { await a.call('caret', 'bravo'); await a.key('Enter') }, type('charlie', ' zulu'),
    ['text|alpha bravo charlie zulu delta', two, three], ['text|alpha bravo', 'text| charlie zulu delta', two, three])
  await step('a join, somebody types in the second line', PLAIN, async ({ a }) => { await a.call('caret', 'echo', false); await a.key('Backspace') }, type('foxtrot', ' zulu'),
    [one, 'text|echo foxtrot zulu golf hotel', three], ['text|alpha bravo charlie deltaecho foxtrot zulu golf hotel', three])
  await step('a deletion over two lines, of different kinds', [{ kind: 'heading', text: 'alpha bravo' }, { kind: 'check', checked: true, text: 'charlie delta' }], async ({ a }) => { await a.call('select', 'bravo', 'charlie'); await a.key('Backspace') }, type('delta', ' zulu'),
    ['heading|alpha bravo', 'check!|charlie delta zulu'], ['heading|alpha  delta zulu'])
  await step('bold, somebody types in it', PLAIN, async ({ a }) => { await a.call('select', 'bravo', 'charlie'); await a.key('ControlOrMeta+b') }, type('bravo', ' zulu'),
    ['text|alpha bravo zulu charlie delta', two, three], ['text|alpha <bold:bravo zulu charlie> delta', two, three])
  await step('a list made, somebody ticks and types elsewhere', [...PLAIN, ...TASKS], async ({ a }) => { await a.call('select', 'alpha', 'golf'); await a.do(() => app.editor.commands.toggleKind('bullet')) },
    [() => { app.editor.view.dispatch(app.editor.state.tr.setNodeAttribute(app.find('eggs') - 1, 'checked', true)) }],
    [one, two, three, 'check|milk', 'check!|eggs', 'check|bread'], [one.replace('text', 'bullet'), two.replace('text', 'bullet'), three, 'check|milk', 'check!|eggs', 'check|bread'])
  await step('a paste of three lines is one step', PLAIN, async ({ a }) => { await a.call('caret', 'bravo'); await a.type('x'); await a.call('paste', { 'text/plain': '1\n2\n3' }) }, type('alpha', ' zulu'),
    ['text|alpha zulu bravox charlie delta', two, three], ['text|alpha zulu bravox1', 'text|2', 'text|3 charlie delta', two, three])
  await step('only the last burst of typing', PLAIN, async ({ a }) => { await a.call('caret', 'bravo'); await a.type(' one'); await pause(); await a.type(' two') }, null,
    ['text|alpha bravo one charlie delta', two, three], ['text|alpha bravo one two charlie delta', two, three])

  await test(G, 'nothing of one\'s own: undo changes nothing', PLAIN, async (room, is) => {
    await room.a.call('caret', 'bravo'); await room.fromB(...type('alpha', ' zulu'))
    await room.a.key(Z); await sleep(20)
    is('text', (await texts(room.a))[0], 'alpha zulu bravo charlie delta')
  })
  await test(G, 'my text was deleted by somebody: undo and redo change nothing for them', PLAIN, async (room, is) => {
    await room.a.call('caret', 'bravo'); await room.a.type(' mine'); await room.sync(room.a); await room.sync(room.b)
    await room.fromB(() => { app.select(' mine'); app.editor.commands.deleteSelection() })
    await room.a.key(Z); await sleep(20); await room.a.key(R); await sleep(20)
    is('text', (await texts(room.a))[0], 'alpha bravo charlie delta')
  })
  await test(G, 'somebody typed, unseen, in a range I deleted; then I undo', PLAIN, async (room, is) => {
    await room.b.do(...type('charlie', ' zulu'))
    await room.a.call('select', 'bravo', 'delta'); await room.a.key('Backspace')
    await room.settle()
    await room.a.key(Z); await sleep(20); await room.settle()
    const text = (await texts(room.b))[0]
    for (const w of ['alpha', 'bravo', 'charlie', 'zulu', 'delta']) is(w, count(text, w), 1)
    return { text }
  })
  await test(G, 'the selection comes back with the text', PLAIN, async (room, is) => {
    await room.a.call('select', 'bravo', 'charlie'); await room.a.type('new')
    await room.fromB(...type('alpha', ' zulu'))
    await room.a.key(Z); await sleep(20)
    const { inside, browserAgrees } = await room.a.call('where')
    is('selection', { inside, browserAgrees }, { inside: 'bravo charlie', browserAgrees: true })
  })
  await test(G, 'both delete the same word unseen, then both undo unseen', PLAIN, async (room, is) => {
    for (const p of [room.a, room.b]) { await p.call('select', 'charlie'); await p.key('Backspace') }
    await room.settle()
    for (const p of [room.a, room.b]) await p.key(Z)
    await sleep(20); await room.settle()
    is('charlie', count((await texts(room.a))[0], 'charlie'), 1)
  })
  await test(G, 'both delete the same word unseen, then undo one after the other, seeing each other', PLAIN, async (room, is) => {
    for (const p of [room.a, room.b]) { await p.call('select', 'charlie'); await p.key('Backspace') }
    for (const p of [room.a, room.b]) { await room.settle(); await p.key(Z); await sleep(20) }
    await room.settle()
    is('charlie', count((await texts(room.a))[0], 'charlie'), 1)
  })
  await test(G, 'the undo of the menu bar (beforeinput historyUndo)', PLAIN, async (room, is) => {
    await room.a.call('caret', 'bravo'); await room.a.type(' mine')
    await room.a.do(() => app.editor.view.dom.dispatchEvent(new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true })))
    await sleep(20)
    is('text', (await texts(room.a))[0], 'alpha bravo charlie delta')
  })
}

// --- 3. composing --------------------------------------------------------------------
async function composing() {
  const G = '3 composing'
  const KEYS = {
    'Chinese (n, ni, nihao, 你好)': [['n', 'ni', 'nih', 'niha', 'nihao'], '你好'],
    'Japanese (か, かん, 漢字)': [['k', 'か', 'かn', 'かん', 'かんじ', '漢字'], '漢字'],
    'a dead key (´, é)': [['´'], 'é'],
  }
  const places = {
    'in another line': [...type('juliet', ' zulu')],
    'before it in the same line': [...type('alpha', ' zulu')],
    'right behind it': [...type('bravo', ' zulu')],
    'Enter in the same line': [() => { app.caret('alpha'); app.editor.commands.splitLine(); app.editor.commands.insertContent({ type: 'text', text: 'zulu' }) }],
    'the line becomes a checklist item': [() => { app.caret('delta'); app.editor.commands.insertContent({ type: 'text', text: ' zulu' }); app.editor.commands.toggleKind('check') }],
    'the word before it is deleted': [() => { app.select('alpha'); app.editor.commands.deleteSelection(); app.caret('delta'); app.editor.commands.insertContent({ type: 'text', text: 'zulu' }) }],
  }
  const compose = async (p, text) => p.cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  for (const hold of [true, false]) for (const [method, [steps, final]] of Object.entries(KEYS)) for (const [where, [f, arg]] of Object.entries(places))
    await test(hold ? G : '3x composing, without holding remote changes back', `${method}; remote: ${where}`, PLAIN, async (room, is) => {
      const { a } = room
      await a.call('caret', 'bravo'); await a.type('<')
      for (const [i, text] of steps.entries()) { await compose(a, text); await sleep(15); if (i === Math.floor((steps.length - 1) / 2)) await room.fromB(f, arg) }
      await a.cdp.send('Input.insertText', { text: final })
      await a.type('>')
      await sleep(150); await room.settle()
      const text = (await texts(room.b)).join('\n')
      is('composed text', text.match(/<[^>]*>/)?.[0], `<${final}>`)
      is('remote text', count(text, 'zulu'), 1)
      for (const w of ['bravo', 'charlie', 'delta', 'echo', 'juliet']) is(w, count(text, w), 1)
      is('leftovers', steps.filter((s) => s !== final && /^[a-z´]+$/.test(s) && s.length > 1 && text.includes(s)), [])
    }, { browsers: ['chromium'], hold, ...(hold ? {} : { expect: 'only shows why they are held back' }) })
  await test(G, 'a remote change at every step of the composition', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', 'bravo')
    for (const text of ['n', 'ni', 'nih', 'niha', 'nihao']) { await compose(a, text); await room.fromB(...type('alpha', 'z')); is('held', (await texts(a))[0].startsWith('alphaz'), false) }
    await a.cdp.send('Input.insertText', { text: '你好' })
    await sleep(150)
    is('text', (await texts(a))[0], 'alphazzzzz bravo你好 charlie delta')
    is('cursor', (await a.call('where')).before.endsWith('你好'), true)
  }, { browsers: ['chromium'] })
  await test(G, 'cancelled composition', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', 'bravo'); await compose(a, 'ni'); await room.fromB(...type('alpha', ' zulu')); await compose(a, '')
    await sleep(150)
    is('text', (await texts(a))[0], 'alpha zulu bravo charlie delta')
  }, { browsers: ['chromium'] })
  await test(G, 'composing over a selection that spans two lines', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('select', 'charlie', 'foxtrot'); await compose(a, 'ni'); await sleep(20); await room.fromB(...type('golf', ' zulu')); await compose(a, 'nihao')
    await a.cdp.send('Input.insertText', { text: '你好' }); await sleep(150)
    is('texts', await texts(a), ['alpha bravo 你好 golf zulu hotel', 'india juliet'])
  }, { browsers: ['chromium'] })
  await test(G, 'composing in an empty line and in an empty description', null, async (room, is) => {
    const { a } = room
    await a.do(() => app.editor.view.focus()); await compose(a, 'ni'); await sleep(20)
    await room.b.do(() => app.editor.commands.insertContent({ type: 'text', text: 'zulu' })); await room.sync(room.b); await room.sync(a)
    await a.cdp.send('Input.insertText', { text: '你好' }); await sleep(150); await room.settle()
    const text = (await texts(a)).join('|')
    is('both once', [count(text, '你好'), count(text, 'zulu'), text.includes('ni')], [1, 1, false])
    return { text }
  }, { browsers: ['chromium'] })
  await test(G, 'accent menu: the letter already typed is replaced (e, é)', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', 'bravo'); await a.type('e')
    await a.cdp.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1, replacementStart: 11, replacementEnd: 12 })
    await room.fromB(...type('delta', ' zulu'))
    await a.cdp.send('Input.insertText', { text: 'é' }); await sleep(150)
    is('text', (await texts(a))[0], 'alpha bravoé charlie delta zulu')
  }, { browsers: ['chromium'] })
  await test(G, 'a slow composition is one step of undo', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', 'bravo')
    for (const text of ['n', 'ni', 'nihao']) { await compose(a, text); await sleep(600) }
    await a.cdp.send('Input.insertText', { text: '你好' }); await sleep(150)
    is('typed', (await texts(a))[0], 'alpha bravo你好 charlie delta')
    await a.key('ControlOrMeta+z'); await sleep(30)
    is('undone', (await texts(a))[0], 'alpha bravo charlie delta')
  }, { browsers: ['chromium'] })
  await test(G, 'emoji: insert, replace by one that shares half of it, families, remote changes between', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', 'bravo'); await a.page.keyboard.insertText('😀'); await room.fromB(...type('alpha', '😁'))
    await a.page.keyboard.insertText('👩‍👩‍👧'); await room.fromB(...type('bravo', '🙂'))
    await a.key('Shift+ArrowLeft'); await a.page.keyboard.insertText('👨‍👩‍👧')
    await a.call('select', '😀'); await a.page.keyboard.insertText('😃'); await sleep(20)
    const line = (await texts(a))[0]
    is('halves', /\ufffd/.test(line), false)
    is('emoji', ['😁', '😃', '👨‍👩‍👧', '🙂', '😀', '👩‍👩'].map((e) => count(line, e)), [1, 1, 1, 1, 0, 0])
    return { line }
  })
  // WebKit has no way to drive an input method. This plays its events and changes the page as it would.
  await test(G, 'simulated events (not a real input method): remote changes wait and nothing doubles', PLAIN, async (room, is) => {
    const { a } = room
    await a.call('caret', 'bravo')
    const play = (event, data, text) => a.do(([event, data, text]) => {
      const el = app.editor.view.dom
      if (text !== null) {
        const sel = getSelection(), node = sel.anchorNode
        const from = window.from ??= sel.anchorOffset
        node.replaceData(from, window.len ?? 0, text); window.len = text.length; sel.collapse(node, from + text.length)
      }
      el.dispatchEvent(new CompositionEvent(event, { data, bubbles: true }))
    }, [event, data, text])
    await play('compositionstart', '', null)
    for (const text of ['n', 'ni', 'nihao']) { await play('compositionupdate', text, text); await sleep(20); await room.fromB(...type('alpha', 'z')) }
    is('held', (await texts(a))[0].startsWith('alphaz'), false)
    await play('compositionend', '你好', '你好'); await sleep(200)
    is('text', (await texts(a))[0], 'alphazzz bravo你好 charlie delta')
  })
}

// --- 4. paste --------------------------------------------------------------------------
async function paste() {
  const G = '4 paste'
  const into = async (name, data, want, { seed = PLAIN, at = ['bravo'], ...options } = {}) => test(G, name, seed, async (room, is) => {
    await room.a.call('caret', ...at)
    await room.b.do(...type(seed.at(-1).text.split(' ')[0], ' zulu')) // unseen by A when it pastes
    await room.a.call('paste', data)
    await room.settle()
    is('lines', (await room.a.call('shape')).map((l) => l.replace(' zulu', '')), want)
    is('remote text', count((await texts(room.a)).join(), 'zulu'), 1)
    await room.a.type('!'); await room.settle()
  }, options)
  const rest = PLAIN.slice(1).map((l) => `text|${l.text}`)
  const EMPTY = { seed: L('text', 'one', '', 'two'), at: ['one'] }
  await into('plain text', { 'text/plain': ' new words' }, ['text|alpha bravo new words charlie delta', ...rest])
  await into('several lines of plain text, one of them empty, Windows line ends', { 'text/plain': 'x\r\n\r\ny' }, ['text|alpha bravox', 'text|', 'text|y charlie delta', ...rest])
  await into('several lines of plain text in a list', { 'text/plain': 'x\ny' }, ['check|milkx', 'check|y', 'check|eggs', 'check|bread'], { seed: TASKS, at: ['milk'] })
  await into('formatted text in a line', { 'text/html': '<meta charset="utf-8"><b>bold</b> and <a href="https://example.com/a">link</a>', 'text/plain': 'bold and link' },
    ['text|alpha bravo<bold:bold> and <link=https://example.com/a:link> charlie delta', ...rest])
  const html = async (name, source, want) => test(G, name, L('text', 'one', '', 'two'), async (room, is) => {
    await room.a.call('caret', 'one'); await room.a.key('ArrowDown'); await sleep(50) // the empty line
    await room.b.do(...type('two', ' zulu'))
    await room.a.call('paste', { 'text/html': source, 'text/plain': 'the plain version' })
    await room.settle()
    is('lines', await room.a.call('shape'), ['text|one', ...want, 'text|two zulu'])
  })
  await html('a web page: headings, nested lists, numbers, code, a quote', `<html><body><!--StartFragment--><h2>Title <em>x</em></h2>
    <p>Some   <strong>text</strong>
    here</p><ul><li>a<ul><li>a1</li><li><p>a2</p></li></ul></li><li>b</li></ul><ol><li>n1</li><li>n2</li></ol>
    <pre><code>if (x) {\n  y()\n\n}</code></pre><blockquote><p>quoted</p></blockquote><!--EndFragment--></body></html>`,
    ['heading|Title <italic:x>', 'text|Some <bold:text> here', 'bullet|a', 'bullet1|a1', 'bullet1|a2', 'bullet|b', 'number|n1', 'number|n2', 'code|if (x) {', 'code|  y()', 'code|', 'code|}', 'text|quoted'])
  await html('Google Docs: everything in a <b>, lists nested beside their item', `<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700">Bold</span><span style="font-weight:400"> not</span></p><ul><li dir="ltr" aria-level="1"><p dir="ltr"><span>top</span></p></li><ul><li dir="ltr" aria-level="2"><p><span>below</span></p></li></ul></ul></b><br class="Apple-interchange-newline">`,
    ['text|<bold:Bold> not', 'bullet|top', 'bullet1|below'])
  await html('GitHub: a checklist', `<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked> done</li><li class="task-list-item"><input type="checkbox"> open</li></ul>`,
    ['check!|done', 'check|open'])
  await html('another Tiptap editor: its own nested lists', `<ul data-type="taskList" data-pm-slice="2 2 []"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>done</p></div></li><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p>open</p></div></li></ul>`,
    ['check!|done', 'check|open'])
  await html('a table, line breaks, a script and an unsafe link', `<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table><div>x<br>y</div><script>window.hacked = 1</script><p><a href="javascript:alert(1)">bad</a></p>`,
    ['text|a b', 'text|c d', 'text|x', 'text|y', 'text|bad'])
  await test(G, 'copy in this editor and paste: kinds, ticks, indents and marks stay', [{ kind: 'check', checked: true, text: 'milk' }, { kind: 'number', indent: 2, text: 'eggs ham' }, { kind: 'code', text: '  a  b' }, { kind: 'text', text: '' }], async (room, is) => {
    const { a } = room
    await a.call('select', 'ham'); await a.key('ControlOrMeta+b')
    const before = (await a.call('shape')).slice(0, 3)
    await a.do(() => { const { state, view } = app.editor; app.editor.commands.setTextSelection({ from: 1, to: app.find('  a  b', true) }) })
    const data = await a.call('copy')
    await a.do(() => { app.editor.commands.setTextSelection(app.editor.state.doc.content.size - 1) })
    await a.call('paste', data)
    is('lines', await a.call('shape'), [...before, ...before])
  })
  await test(G, 'pasting over a selection in which somebody types meanwhile', PLAIN, async (room, is) => {
    await room.a.call('select', 'charlie', 'foxtrot')
    await room.b.do(...type('delta', ' zulu'))
    await room.a.call('paste', { 'text/plain': 'x\ny' }); await room.settle()
    const all = (await texts(room.a)).join('\n')
    is('words', ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'zulu'].map((w) => count(all, w)), [1, 1, 0, 0, 0, 0, 1, 1])
    return { all }
  })
  await test(G, 'both paste a list at the same place, unseen', PLAIN, async (room, is) => {
    for (const [p, x] of [[room.a, 'x'], [room.b, 'y']]) { await p.call('caret', 'delta'); await p.key('Enter'); await p.call('paste', { 'text/html': `<ul><li>${x}one</li><li>${x}two</li><li>${x}three</li></ul>` }) }
    await room.settle()
    const lines = await room.a.call('shape')
    for (const w of ['xone', 'xtwo', 'xthree', 'yone', 'ytwo', 'ythree']) is(w, lines.filter((l) => l === `bullet|${w}`).length, 1)
    return { lines }
  })
}

// --- 5. code ------------------------------------------------------------------------------
async function code() {
  const G = '5 code'
  const CODE = [...L('text', 'before'), ...L('code', 'function a() {', '  return 1', '}'), ...L('text', 'after')]
  await test(G, 'typing, Enter keeps the indent, Tab, and nothing becomes bold or a link', CODE, async (room, is) => {
    const { a } = room
    await a.call('caret', 'return 1'); await a.key('Enter'); await a.type('**x** `y` https://example.com ')
    await room.fromB(...type('before', ' zulu'))
    await a.key('Enter'); await a.key('Tab'); await a.type('z'); await a.key('Shift+Tab')
    is('lines', await a.call('shape'), ['text|before zulu', 'code|function a() {', 'code|  return 1', 'code|  **x** `y` https://example.com ', 'code|  z', 'code|}', 'text|after'])
  })
  await test(G, 'Enter in an empty code line leaves the code', L('code', 'x'), async ({ a }, is) => {
    await a.call('caret', 'x'); await a.key('Enter'); await a.key('Enter'); await a.type('text')
    is('lines', await a.call('shape'), ['code|x', 'text|text'])
  })
  await test(G, 'bold does nothing in code; making a line code takes its bold away', PLAIN, async ({ a }, is) => {
    await a.call('select', 'bravo'); await a.key('ControlOrMeta+b'); await a.do(() => app.editor.commands.toggleKind('code'))
    is('made code', (await a.call('shape'))[0], 'code|alpha bravo charlie delta')
    await a.key('ControlOrMeta+b')
    is('bold', (await a.call('shape'))[0], 'code|alpha bravo charlie delta')
  })
  await test(G, 'paste of formatted text into code comes as plain lines, spaces kept', CODE, async (room, is) => {
    const { a } = room
    await a.call('caret', 'return 1')
    await room.b.do(...type('return', ' zulu'))
    await a.call('paste', { 'text/plain': ' +\n    2\n\n\t<b>3</b>', 'text/html': '<b>no</b>' }); await room.settle()
    is('lines', await a.call('shape'), ['text|before', 'code|function a() {', 'code|  return zulu 1 +', 'code|    2', 'code|', 'code|\t<b>3</b>', 'code|}', 'text|after'])
  })
  await test(G, 'both write in one block, one presses Enter where the other types', CODE, async (room, is) => {
    const { a, b } = room
    await a.call('caret', 'return'); await a.key('Enter'); await a.type('A1')
    await b.call('caret', 'return 1'); await b.type(' + 2'); await b.key('Enter'); await b.type('B1')
    await room.settle()
    is('lines', await a.call('shape'), ['text|before', 'code|function a() {', 'code|  return', 'code|  A1 1 + 2', 'code|  B1', 'code|}', 'text|after'])
  })
  await test(G, 'one makes a line of the block text while the other types in it and below', CODE, async (room, is) => {
    const { a, b } = room
    await a.call('caret', 'return'); await a.do(() => app.editor.commands.toggleKind('code'))
    await b.call('caret', 'return 1'); await b.type(' + 2'); await b.call('caret', '}'); await b.type(';')
    await room.settle()
    is('lines', await a.call('shape'), ['text|before', 'code|function a() {', 'text|  return 1 + 2', 'code|};', 'text|after'])
  })
  await test(G, 'one makes a line code while the other makes a word in it bold', PLAIN, async (room, is, problems) => {
    const { a, b } = room
    await a.call('caret', 'alpha'); await a.do(() => app.editor.commands.toggleKind('code'))
    await b.call('select', 'bravo'); await b.key('ControlOrMeta+b')
    await room.settle()
    const merged = (await a.call('shape'))[0]
    await a.call('caret', 'delta'); await a.type('!'); await room.settle()
    is('after the next letter', (await b.call('shape'))[0], 'code|alpha bravo charlie delta!')
    return { merged }
  })
}

// --- 6. formatting and the edges of lines ------------------------------------------------------
async function formatting() {
  const G = '6 formatting'
  const keys = async (name, seed, run, want, options) => test(G, name, seed, async (room, is) => {
    await run(room.a, room)
    if (want) { await room.settle(); is('lines', await room.a.call('shape'), want) }
  }, options)
  const [one, two, three] = PLAIN.map((l) => `text|${l.text}`)
  await keys('bold and italic with keys, somebody types in the word', PLAIN, async (a, room) => {
    await a.call('select', 'bravo', 'charlie'); await a.key('ControlOrMeta+b')
    await room.b.do(...type('bravo', ' zulu')) // unseen
    await a.call('select', 'charlie', 'delta'); await a.key('ControlOrMeta+i')
  }, ['text|alpha <bold:bravo zulu ><bold+italic:charlie><italic: delta>', two, three])
  await keys('one makes bold what the other makes bold and link', PLAIN, async (a, room) => {
    await a.call('select', 'bravo', 'charlie'); await a.key('ControlOrMeta+b')
    await room.b.call('select', 'charlie'); await room.b.key('ControlOrMeta+b'); await room.b.do(() => app.editor.commands.setLink({ href: 'https://example.com' }))
  }, ['text|alpha <bold:bravo ><bold+link=https://example.com:charlie> delta', two, three])
  await keys('two different links on the same word: one wins', PLAIN, async (a, room) => {
    for (const [p, x] of [[a, 'a'], [room.b, 'b']]) { await p.call('select', 'charlie'); await p.do((x) => app.editor.commands.setLink({ href: `https://example.com/${x}` }), x) }
    await room.settle()
    const line = (await a.call('shape'))[0]
    if (!/^text\|alpha bravo <link=https:\/\/example.com\/[ab]:charlie> delta$/.test(line)) throw new Error(line)
  })
  await keys('code and bold on the same word: both stay', PLAIN, async (a, room) => {
    await a.call('select', 'charlie'); await a.key('ControlOrMeta+b')
    await room.b.call('select', 'charlie'); await room.b.do(() => app.editor.commands.toggleCode())
  }, ['text|alpha bravo <bold+code:charlie> delta', two, three])
  await keys('typing **bold** and a web address', L('text', 'x'), async (a, room) => {
    await a.call('caret', 'x'); await a.type(' **so** https://example.com '); await room.settle()
  }, ['text|x <bold:so> <link=https://example.com:https://example.com> '])
  await test(G, 'a web address that somebody else types is not written again by the reader', PLAIN, async (room, is) => {
    await room.b.call('caret', 'juliet'); await room.b.type(' https://example.com '); await room.sync(room.b); await room.sync(room.a)
    is('written by the reader', await room.a.call('take'), null)
  })
  await keys('Enter: at the end, in the middle, at the start of an item', TASKS, async (a) => {
    await a.call('caret', 'milk'); await a.key('Enter'); await a.type('ham')
    await a.call('caret', 'eg'); await a.key('Enter')
    await a.call('caret', 'bread', false); await a.key('Enter')
  }, ['check|milk', 'check|ham', 'check|eg', 'check|gs', 'check|', 'check|bread'])
  await keys('Enter at the start of a ticked item: the tick stays with its text', [{ kind: 'check', checked: true, text: 'milk' }], async (a) => {
    await a.call('caret', 'milk', false); await a.key('Enter')
  }, ['check|', 'check!|milk'])
  await keys('Enter behind a heading gives text; Enter in an empty item leaves the list', [...L('heading', 'title'), ...L('bullet', 'a')], async (a) => {
    await a.call('caret', 'title'); await a.key('Enter'); await a.type('text')
    await a.call('caret', 'a'); await a.key('Enter'); await a.key('Tab'); await a.key('Enter'); await a.key('Enter'); await a.type('out')
  }, ['heading|title', 'text|text', 'bullet|a', 'text|out'])
  await keys('Backspace at the start: kind, then indent, then join', [...L('text', 'a'), { kind: 'bullet', indent: 1, text: 'b' }], async (a) => {
    await a.call('caret', 'b', false); await a.key('Backspace')
    const first = await a.call('shape'); await a.key('Backspace'); const second = await a.call('shape'); await a.key('Backspace'); await a.type('-')
    if (JSON.stringify([first[1], second[1]]) !== '["text1|b","text|b"]') throw new Error(JSON.stringify([first, second]))
  }, ['text|a-b'])
  await keys('Backspace behind an empty line keeps this line what it is; Delete at the end joins', [...L('text', 'a', ''), ...L('text', 'b', 'c')], async (a) => {
    await a.call('caret', 'b', false); await a.key('Backspace'); await a.call('caret', 'b'); await a.key('Delete')
  }, ['text|a', 'text|bc'])
  await keys('Backspace at the very start and Delete at the very end do nothing', PLAIN, async (a) => {
    await a.call('caret', 'alpha', false); await a.key('Backspace'); await a.call('caret', 'juliet'); await a.key('Delete')
  }, [one, two, three])
  await keys('select all, delete, and type again, while somebody types', PLAIN, async (a, room) => {
    await a.do(() => app.editor.view.focus()); await a.key('ControlOrMeta+a'); await a.key('Backspace'); await a.type('new')
    await room.b.do(...type('echo', ' zulu'))
    await room.settle()
    const all = (await texts(a)).join('|')
    if (count(all, 'new') !== 1 || count(all, 'zulu') !== 1 || all.length !== 'new|zulu'.length + (all.includes('|') ? 0 : -1) + 1) throw new Error(all)
  })
  await keys('Tab and Shift-Tab on several lines, somebody types in one', L('bullet', 'a', 'b', 'c'), async (a, room) => {
    await a.call('select', 'b', 'c'); await a.key('Tab'); await a.key('Tab'); await a.key('Shift+Tab')
    await room.b.do(...type('b', ' zulu'))
  }, ['bullet|a', 'bullet1|b zulu', 'bullet1|c'])
  await keys('a click on the checkbox, while somebody types in the item and adds one behind it', TASKS, async (a, room) => {
    await a.call('caret', 'milk')
    await a.page.locator('input[type=checkbox]').nth(1).click()
    const { before } = await a.call('where')
    if (before !== 'milk') throw new Error(`the cursor moved: ${before}`)
    await room.b.call('caret', 'eggs'); await room.b.type(' zulu'); await room.b.key('Enter'); await room.b.type('ham')
    await room.settle()
    if (!await room.b.page.locator('input[type=checkbox]').nth(1).isChecked()) throw new Error('B does not see the tick')
  }, ['check|milk', 'check!|eggs zulu', 'check|ham', 'check|bread'])
  await keys('both press Enter at the end of the same item and type', TASKS, async (a, room) => {
    for (const [p, w] of [[a, 'xray'], [room.b, 'yankee']]) { await p.call('caret', 'eggs'); await p.key('Enter'); await p.type(w) }
    await room.settle()
    const lines = (await a.call('shape')).sort()
    if (JSON.stringify(lines) !== JSON.stringify(['milk', 'eggs', 'bread', 'xray', 'yankee'].map((w) => `check|${w}`).sort())) throw new Error(JSON.stringify(lines))
  })
  await keys('a row from a newer app: unknown kind, mark and attribute', PLAIN, async (a, room) => {
    await room.b.do(() => { const { ytext, ends, kinds } = app.binding; app.doc.transact(() => { kinds.set(`${ends[1]}:kind`, 'callout'); kinds.set(`${ends[1]}:indent`, 99); kinds.set(`${ends[1]}:colour`, 'red'); ytext.format(0, 5, { highlight: true }) }, 'newer') })
    await room.sync(room.b); await room.sync(a)
    await a.call('caret', 'echo'); await a.type('!')
    await room.settle()
    if (!await room.b.do(() => app.binding.kinds.get(`${app.binding.ends[1]}:kind`) === 'callout' && app.binding.kinds.get(`${app.binding.ends[1]}:colour`) === 'red' && JSON.stringify(app.binding.ytext.toDelta()[0].attributes) === '{"highlight":true}')) throw new Error('what this app does not know was overwritten')
  }, [one, 'text8|echo! foxtrot golf hotel', three])
}

// --- 7. random -----------------------------------------------------------------------------------
function random(seed) { // mulberry32
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
/**
 * Three people, real keys, rows carried at random moments, also in the middle of a composition. Every
 * character typed is another one (Chinese, so none is a key), which makes it possible to follow each:
 * lost is one that is gone although nobody's edit removed it on their own screen.
 */
async function fuzz(seed, withUndo) {
  const next = random(seed)
  const int = (n) => Math.floor(next() * n)
  const of = (list) => list[int(list.length)]
  let char = 0x4e00
  const fresh = (n) => Array.from({ length: n }, () => String.fromCharCode(char++)).join('')
  const start = Array.from({ length: 5 }, () => ({ kind: of(['text', 'bullet', 'check', 'code']), text: fresh(6) }))
  const room = await Room.open(browser, start, 3, { id: [1, 2, 3].map(() => 1 + int(1e9)) })
  const removed = new Set(), restored = new Map(), log = [] // restored: who ever brought it back with undo or redo
  const chars = async (p) => { const all = new Map(); for (const c of (await texts(p)).join('')) all.set(c, (all.get(c) ?? 0) + 1); return all } // how often each is there
  const chrome = room.type === 'chromium'
  const kinds = { type: 8, caret: 3, backspace: 3, enter: 3, range: 3, bold: 1, tab: 1, shiftTab: 1, kind: 2, tick: 1, paste: 2, undo: withUndo ? 2 : 0, redo: withUndo ? 1 : 0, compose: chrome ? 2 : 0, arrows: 2 }
  const bag = Object.entries(kinds).flatMap(([k, n]) => Array(n).fill(k))
  const bad = []
  try {
    for (let step = 0; step < 60; step++) {
      const p = of(room.people)
      const kind = of(bag)
      const before = await chars(p)
      const first = char
      const place = () => p.do((x) => { const { doc } = app.editor.state; const at = 1 + Math.floor(x * (doc.content.size - 1)); app.pick(at, at) }, next())
      log.push(`${p.name} ${kind}`)
      if (kind === 'type') { await place(); await p.page.keyboard.insertText(fresh(1)); await p.page.keyboard.insertText(fresh(1 + int(3))) }
      else if (kind === 'caret') await place()
      else if (kind === 'backspace') { await place(); await p.key(of(['Backspace', 'Delete'])) }
      else if (kind === 'enter') { await place(); await p.key('Enter'); if (next() < 0.5) await p.page.keyboard.insertText(fresh(2)) }
      else if (kind === 'range' || kind === 'bold' || kind === 'kind') {
        await place()
        await p.do((n) => { const { doc, selection } = app.editor.state; app.pick(selection.from, Math.min(selection.from + n, doc.content.size - 1)) }, 1 + int(12))
        if (kind === 'bold') await p.key('ControlOrMeta+b')
        else if (kind === 'kind') await p.do((k) => { app.editor.commands.toggleKind(k) }, of(['heading', 'bullet', 'number', 'check', 'code']))
        else if (next() < 0.5) await p.key('Backspace'); else await p.page.keyboard.insertText(fresh(2))
      } else if (kind === 'tab') { await place(); await p.key('Tab') } else if (kind === 'shiftTab') { await place(); await p.key('Shift+Tab') }
      else if (kind === 'tick') { const boxes = p.page.locator('input[type=checkbox]'); const n = await boxes.count(); if (n) await boxes.nth(int(n)).click() }
      else if (kind === 'paste') {
        await place()
        const [x, y, z, w] = [fresh(2), fresh(1), fresh(1), fresh(1)]
        await p.call('paste', next() < 0.5 ? { 'text/plain': `${x}\n${y}${z}${w}` } : { 'text/html': `<ul><li>${x}</li><li><b>${y}</b>${z}</li></ul><p>${w}</p>`, 'text/plain': `${x}\n${y}${z}\n${w}` })
      }
      else if (kind === 'undo' || kind === 'redo') { await p.key(kind === 'undo' ? 'ControlOrMeta+z' : 'ControlOrMeta+Shift+z'); await p.do(() => 0) }
      else if (kind === 'arrows') { for (let i = 0; i < 3; i++) await p.key(of(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowRight', 'Shift+ArrowDown'])) }
      else if (kind === 'compose') {
        await place()
        const final = fresh(2)
        for (const text of ['n', 'ni', 'nihao']) {
          await p.cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
          if (next() < 0.5) { const o = of(room.people); if (o !== p) await room.sync(o); await room.sync(p) }
        }
        await p.cdp.send('Input.insertText', { text: final })
      }
      const after = await chars(p)
      const missing = Array.from({ length: char - first }, (_, i) => String.fromCharCode(first + i)).filter((c) => !after.has(c))
      if (missing.length) bad.push(`step ${step}, ${kind}: typed but not there: ${missing.join('')}`)
      // While composing, rows wait, so what is gone here was removed by this person.
      for (const c of before.keys()) if (!after.has(c)) removed.add(c)
      if (kind === 'undo' || kind === 'redo') for (const [c, n] of after) if (n > (before.get(c) ?? 0)) restored.set(c, new Set([...(restored.get(c) ?? []), p.name]))
      if (kind === 'compose') await p.page.waitForFunction(() => !app.binding.waiting)
      if (next() < 0.2) await room.sync(of(room.people))
    }
    bad.push(...await room.settle())
    const all = [...(await texts(room.a)).join('')].filter((c) => c >= '\u4e00' && c <= '\u9fff')
    const now = new Set(all)
    const typed = Array.from({ length: char - 0x4e00 }, (_, i) => String.fromCharCode(0x4e00 + i))
    const lost = typed.filter((c) => !now.has(c) && !removed.has(c))
    const back = [...removed].filter((c) => now.has(c) && !restored.has(c))
    const twice = [...now].filter((c) => count(all.join(''), c) > 1)
    const doubled = twice.filter((c) => !(restored.get(c)?.size > 1)).length
    const byUndo = twice.length - doubled
    // Text of an input method that was replaced must not stay.
    const leftovers = (await texts(room.a)).join('').replace(/[\u4e00-\u9fff\s]/g, '')
    if (lost.length) bad.push(`lost: ${lost.join('')}`)
    if (leftovers) bad.push(`left over: ${leftovers}`)
    await room.close()
    return { seed, bad, lost: lost.length, doubled, byUndo, back: back.length, typed: typed.length, log }
  } catch (e) { await room.close(); return { seed, bad: [`stopped: ${e.message}${room.crash ? ` ${room.crash}` : ''}`], lost: 0, doubled: 0, byUndo: 0, back: 0, typed: 0, log } }
}
async function randomEdits() { for (const withUndo of [false, true]) await randomRuns(withUndo) }
async function randomRuns(withUndo) {
  if (only && !'7 random'.includes(only)) return
  const name = browser.browserType().name()
  const from = Number(process.env.SEED ?? 1)
  const runs = []
  const seeds = Array.from({ length: RUNS }, (_, i) => from + i)
  await Promise.all(Array.from({ length: 4 }, async () => { while (seeds.length) runs.push(await fuzz(seeds.shift(), withUndo)) }))
  runs.sort((x, y) => x.seed - y.seed)
  const sum = (key) => runs.reduce((n, r) => n + r[key], 0)
  const wrong = runs.filter((r) => r.bad.length)
  const detail = { runs: runs.length, edits: runs.length * 60, typed: sum('typed'), lost: sum('lost'), doubled: sum('doubled'), cameBack: sum('back'), doubledByTwoUndos: sum('byUndo'), runsDoubled: runs.filter((r) => r.doubled || r.byUndo).map((r) => r.seed) }
  results.push({ browser: name, group: '7 random', name: `three people, real keys, random syncing${withUndo ? ', with undo and redo' : ''}`, pass: !wrong.length && !detail.doubled && !detail.cameBack && !detail.doubledByTwoUndos, detail, problems: wrong.map((r) => `seed ${r.seed}: ${r.bad.join('; ').slice(0, 500)}`) })
  console.log(`${results.at(-1).pass ? 'PASS' : 'FAIL'} ${name} 7 random ${JSON.stringify(detail)}`)
  for (const r of wrong.slice(0, 6)) console.log(`     seed ${r.seed}: ${r.bad.join('; ').slice(0, 1200)}\n       ${r.log.slice(-6).join(', ')}`)
}

// --- 8. speed ---------------------------------------------------------------------------------------
async function speedOf() {
  if (only && !'8 speed'.includes(only)) return
  const stat = (list) => { const s = [...list].sort((x, y) => x - y); const at = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 100) / 100; return { median: at(0.5), p95: at(0.95), max: at(1), n: s.length } }
  const prose = 'Offline editing has to survive a train tunnel and still merge cleanly afterwards.'
  const name = browser.browserType().name()
  speed[name] = {}
  for (const size of [10, 1000, 5000]) await test('8 speed', `${size} lines`, Array.from({ length: size }, (_, i) => ({ kind: ['text', 'bullet', 'check', 'code'][i % 4], text: `${i} ${prose}` })), async (room, is) => {
    const { a, b } = room
    const mid = `${size >> 1} Offline`
    await a.call('caret', mid); await a.do(() => app.editor.commands.scrollIntoView()); await b.call('caret', `${size >> 1} Offline editing`)
    await a.do(() => { app.spent.write.length = 0; app.spent.receive.length = 0; window.keys = []
      addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => keys.push(performance.now() - t); c.port2.postMessage(0) }) }, true) })
    for (let i = 0; i < 100; i++) { await a.type('x'); await a.do(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r)))) }
    const write = await a.do(() => app.spent.write.splice(0)), key = await a.do(() => keys.splice(0))
    for (let i = 0; i < 100; i++) { await b.type('y'); await room.sync(b); await room.sync(a) }
    const receive = await a.do(() => app.spent.receive.splice(0))
    await a.key('Enter'); for (let i = 0; i < 20; i++) await a.key('Enter')
    const enter = await a.do(() => app.spent.write.splice(0))
    const big = await a.do((text) => { const t = performance.now(); app.paste({ 'text/plain': text }); return performance.now() - t }, Array.from({ length: 1000 }, (_, i) => `p${i} ${prose}`).join('\n'))
    const all = await a.do(() => { app.editor.commands.selectAll(); const t = performance.now(); app.editor.commands.toggleKind('bullet'); return performance.now() - t })
    await room.sync(a); const t = Date.now(); await room.sync(b); const large = Date.now() - t
    const fresh = await b.do((rows) => { document.getElementById('editor').replaceChildren(); app.editor.destroy(); const t = performance.now(); start({ rows }); return performance.now() - t }, room.rows)
    const out = { keyToFrame: stat(key), bindingPerKey: stat(write), remoteLetter: stat(receive), bindingPerEnter: stat(enter), paste1000Lines: Math.round(big), allLinesToList: Math.round(all), receiveBoth: large, open: Math.round(fresh) }
    speed[name][size] = out
    if (size === 1000) { is('binding within 4 ms for 95% of keys', out.bindingPerKey.p95 <= 4, true); is('a remote letter within 16 ms for 95%', out.remoteLetter.p95 <= 16, true); is('key to frame within 50 ms for 95%', out.keyToFrame.p95 <= 50, true) }
    return out
  }, { timed: true })
}

for (const engine of [chromium, webkit]) {
  if (process.env.BROWSER && process.env.BROWSER !== engine.name()) continue
  browser = await engine.launch({ headless: true })
  console.log(`\n=== ${engine.name()} ${browser.version()}`)
  for (const part of [cursor, undo, composing, paste, code, formatting, randomEdits, speedOf]) await part()
  speed[`${engine.name()} version`] = browser.version()
  await browser.close()
}
if (!only && !process.env.BROWSER) {
  mkdirSync(new URL('../results/', import.meta.url), { recursive: true })
  writeFileSync(new URL('../results/browser.json', import.meta.url), JSON.stringify({ results, speed }, null, 1) + '\n')
}
const failed = results.filter((r) => !r.pass && !r.expect)
console.log(`\n${results.filter((r) => r.pass && !r.expect).length} passed, ${failed.length} failed; without holding back: ${results.filter((r) => r.expect && r.pass).length} of ${results.filter((r) => r.expect).length} right`)
for (const f of failed) console.log(`FAIL ${f.browser} ${f.group}: ${f.name}`)
process.exit(failed.length ? 1 : 0)
