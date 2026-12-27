import { count, inRoom, is, L, PLAIN, sleep, type, type Remote } from './room'

const caret = (
  name: string,
  f: Remote,
  arg: string[] | null,
  want: { before: string; after: string },
  at: [string, boolean] = ['bravo', true],
) =>
  inRoom(`cursor: ${name}`, PLAIN, async (room) => {
    const { a } = room
    await a.call('caret', ...at)
    await room.fromB(f, arg)
    is('cursor', await a.call('where'), {
      before: want.before,
      inside: '',
      after: want.after,
      backwards: false,
      browserAgrees: true,
    })
    await a.type('XY') // and the next letters go there
    const all = (await a.texts()).join('\n')
    if (!all.includes(`${want.before.slice(-5)}XY${want.after.slice(0, 5)}`))
      is('typed at', all, `${want.before}XY${want.after}`)
  })
caret('typing before it in the line', ...type('alpha', ' zulu'), { before: 'a zulu bravo', after: ' charlie del' })
caret('typing behind it in the line', ...type('charlie', ' zulu'), { before: 'alpha bravo', after: ' charlie zul' })
caret('typing at the same place', ...type('bravo', 'zulu'), { before: 'alpha bravo', after: 'zulu charlie' })
caret('typing in a line above', ...type('alpha', ' zulu'), { before: 'echo foxtrot', after: ' golf hotel\n' }, [
  'foxtrot',
  true,
])
caret(
  'Enter in front of it',
  () => {
    ed.caret('alpha')
    ed.editor.commands.splitLine()
  },
  null,
  { before: 'alpha\n bravo', after: ' charlie del' },
)
caret(
  'Enter exactly there',
  () => {
    ed.caret('bravo')
    ed.editor.commands.splitLine()
  },
  null,
  { before: 'alpha bravo', after: '\n charlie de' },
)
caret(
  'Enter where its line starts',
  () => {
    ed.caret('echo', false)
    ed.editor.commands.splitLine()
  },
  null,
  { before: 'rlie delta\n\n', after: 'echo foxtrot' },
  ['echo', false],
)
caret(
  'its line is joined to the one before',
  () => {
    ed.caret('echo', false)
    ed.editor.commands.joinLine()
  },
  null,
  { before: 'echo foxtrot', after: ' golf hotel\n' },
  ['foxtrot', true],
)
caret(
  'the text around it is deleted',
  () => {
    ed.select('bravo', 'charlie')
    ed.editor.commands.deleteSelection()
  },
  null,
  { before: 'alpha ', after: ' delta\necho ' },
)
caret(
  'its line is deleted',
  () => {
    const [line, pos] = [ed.editor.state.doc.child(0), 0]
    ed.editor.view.dispatch(ed.editor.state.tr.delete(pos, line.nodeSize))
  },
  null,
  { before: '', after: 'echo foxtrot' },
)
caret(
  'its line becomes a checklist item, indented',
  () => {
    ed.caret('alpha')
    ed.editor.commands.toggleKind('check')
    ed.editor.commands.indentLines(1)
  },
  null,
  { before: 'alpha bravo', after: ' charlie del' },
)
caret(
  'two distant changes in one row',
  () => {
    ed.caret('alpha')
    ed.editor.commands.insertContent({ type: 'text', text: ' zulu' })
    ed.caret('india')
    ed.editor.commands.insertContent({ type: 'text', text: ' yankee' })
  },
  null,
  { before: 'echo foxtrot', after: ' golf hotel\n' },
  ['foxtrot', true],
)

const range = (name: string, f: Remote, arg: string[] | null, want: string) => {
  for (const back of [false, true])
    inRoom(`selection${back ? ', backwards' : ''}: ${name}`, PLAIN, async (room) => {
      await room.a.call('select', 'charlie', 'foxtrot', back)
      await room.fromB(f, arg)
      const { inside, backwards, browserAgrees } = await room.a.call('where')
      is('selection', { inside, backwards, browserAgrees }, { inside: want, backwards: back, browserAgrees: true })
    })
}
const all = 'charlie delta\necho foxtrot'
range('typing before it', ...type('alpha', ' zulu'), all)
range('typing in it', ...type('delta', ' zulu'), 'charlie delta zulu\necho foxtrot')
range('typing right behind it', ...type('foxtrot', 'zulu'), all)
range(
  'bold in it',
  () => {
    ed.select('delta', 'echo')
    ed.editor.commands.toggleBold()
  },
  null,
  all,
)
range(
  'Enter in it',
  () => {
    ed.caret('echo')
    ed.editor.commands.splitLine()
  },
  null,
  'charlie delta\necho\n foxtrot',
)
range(
  'its start is deleted',
  () => {
    ed.select('bravo', 'charlie')
    ed.editor.commands.deleteSelection()
  },
  null,
  ' delta\necho foxtrot',
)
range(
  'its lines become a list',
  () => {
    ed.select('alpha', 'golf')
    ed.editor.commands.toggleKind('bullet')
  },
  null,
  all,
)

inRoom('typing 40 letters while somebody types at the same place', PLAIN, async (room) => {
  await room.a.call('caret', 'bravo')
  await room.b.call('caret', 'bravo')
  const mine = 'QWERTYUIOPASDFGHJKLZ'.repeat(2)
  for (const ch of mine) {
    await room.a.type(ch)
    await room.b.type('z')
    await room.sync(room.b)
    await room.sync(room.a)
  }
  await room.settle()
  const line = (await room.a.texts())[0]
  is('the word is in one piece', line.includes(mine), true)
  is('the other is there', count(line, 'z'), 40)
})
inRoom('both typing at the same time, not in turns', PLAIN, async (room) => {
  await room.a.call('caret', 'bravo')
  await room.b.call('caret', 'echo')
  let typing = true
  const carry = (async () => {
    while (typing) {
      await room.sync(room.b)
      await room.sync(room.a)
    }
  })()
  await Promise.all([
    room.a.page.keyboard.type('X'.repeat(150), { delay: 3 }),
    room.b.page.keyboard.type('Y'.repeat(150), { delay: 3 }),
  ])
  typing = false
  await carry
  await room.settle()
  const [one, two] = await room.a.texts()
  is('texts', [one, two], [`alpha bravo${'X'.repeat(150)} charlie delta`, `echo${'Y'.repeat(150)} foxtrot golf hotel`])
})
inRoom('bold switched on, then a remote change, then typing', PLAIN, async (room) => {
  await room.a.call('caret', 'juliet')
  await room.a.key('ControlOrMeta+b')
  await room.fromB(...type('alpha', ' zulu'))
  await room.a.type(' kilo')
  is('line', (await room.a.shape())[2], 'text|india juliet<bold: kilo>')
})
inRoom('selecting with the mouse while a remote change arrives', PLAIN, async (room) => {
  const { a } = room
  const at = (word: string, end: boolean): Promise<[number, number]> =>
    a.do(
      ([w, e]) => {
        const r = ed.editor.view.coordsAtPos(ed.find(w, e))
        return [r.left, (r.top + r.bottom) / 2]
      },
      [word, end] as [string, boolean],
    )
  await a.do(() => ed.editor.view.focus())
  await a.page.mouse.move(...(await at('bravo', false)))
  await a.page.mouse.down()
  await a.page.mouse.move(...(await at('charlie', false)), { steps: 4 })
  await room.fromB(...type('juliet', ' zulu'))
  await room.fromB(...type('delta', ' yankee'))
  await a.page.mouse.move(...(await at('charlie', true)), { steps: 4 })
  await a.page.mouse.up()
  await sleep(50)
  const { inside, browserAgrees } = await a.call('where')
  is('selection', { inside, browserAgrees }, { inside: 'bravo charlie', browserAgrees: true })
})
inRoom(
  'what the person looks at does not move when 20 lines come in above',
  L('text', ...Array.from({ length: 200 }, (_, i) => `line${i}.`)),
  async (room) => {
    const { a } = room
    await a.call('caret', 'line150.')
    await a.do(() => ed.editor.commands.scrollIntoView())
    const y = () => a.do(() => Math.round(ed.editor.view.coordsAtPos(ed.editor.state.selection.head).top))
    const before = await y()
    await room.fromB(() => {
      ed.caret('line3.')
      for (let i = 0; i < 20; i++) {
        ed.editor.commands.splitLine()
        ed.editor.commands.insertContent({ type: 'text', text: `new${i}` })
      }
    })
    await sleep(100)
    is('moved by', (await y()) - before, 0)
    return { visibleAt: before }
  },
)
