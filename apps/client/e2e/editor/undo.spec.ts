import { count, inRoom, is, PLAIN, REDO, sleep, TASKS, type, UNDO, type Remote, type Room, type SeedLine } from './room'

const pause = () => sleep(550) // a new step
const step = (
  name: string,
  seed: SeedLine[],
  mine: (room: Room) => Promise<unknown>,
  theirs: [Remote, string[]?] | null,
  undone: string[],
  redone: string[],
) =>
  inRoom(name, seed, async (room) => {
    const { a } = room
    await mine(room)
    if (theirs) {
      await room.sync(a)
      await room.sync(room.b)
      await room.fromB(...theirs)
    }
    await a.key(UNDO)
    await sleep(20)
    is('after undo', await a.shape(), undone)
    if (theirs) await room.settle()
    await a.key(REDO)
    await sleep(20)
    is('after redo', await a.shape(), redone)
  })
const [one, two, three] = PLAIN.map((l) => `text|${l.text}`)
step(
  'typing, somebody types in the same line',
  PLAIN,
  async ({ a }) => {
    await a.call('caret', 'bravo')
    await a.type(' mine')
  },
  type('charlie', ' zulu'),
  ['text|alpha bravo charlie zulu delta', two, three],
  ['text|alpha bravo mine charlie zulu delta', two, three],
)
step(
  'typing, somebody types inside the word',
  PLAIN,
  async ({ a }) => {
    await a.call('caret', 'bravo')
    await a.type(' mine')
  },
  type(' mi', 'zulu'),
  ['text|alpha bravozulu charlie delta', two, three],
  ['text|alpha bravo mizulune charlie delta', two, three],
)
step(
  'a deletion, somebody types next to it',
  PLAIN,
  async ({ a }) => {
    await a.call('select', 'bravo', 'charlie')
    await a.key('Backspace')
  },
  type('alpha', ' zulu'),
  ['text|alpha zulu bravo charlie delta', two, three],
  ['text|alpha zulu  delta', two, three],
)
step(
  'Enter, somebody types in the second half',
  PLAIN,
  async ({ a }) => {
    await a.call('caret', 'bravo')
    await a.key('Enter')
  },
  type('charlie', ' zulu'),
  ['text|alpha bravo charlie zulu delta', two, three],
  ['text|alpha bravo', 'text| charlie zulu delta', two, three],
)
step(
  'a join, somebody types in the second line',
  PLAIN,
  async ({ a }) => {
    await a.call('caret', 'echo', false)
    await a.key('Backspace')
  },
  type('foxtrot', ' zulu'),
  [one, 'text|echo foxtrot zulu golf hotel', three],
  ['text|alpha bravo charlie deltaecho foxtrot zulu golf hotel', three],
)
step(
  'a deletion over two lines, of different kinds',
  [
    { kind: 'heading', text: 'alpha bravo' },
    { kind: 'check', checked: true, text: 'charlie delta' },
  ],
  async ({ a }) => {
    await a.call('select', 'bravo', 'charlie')
    await a.key('Backspace')
  },
  type('delta', ' zulu'),
  ['heading|alpha bravo', 'check!|charlie delta zulu'],
  ['heading|alpha  delta zulu'],
)
step(
  'bold, somebody types in it',
  PLAIN,
  async ({ a }) => {
    await a.call('select', 'bravo', 'charlie')
    await a.key('ControlOrMeta+b')
  },
  type('bravo', ' zulu'),
  ['text|alpha bravo zulu charlie delta', two, three],
  ['text|alpha <bold:bravo zulu charlie> delta', two, three],
)
step(
  'a list made, somebody ticks and types elsewhere',
  [...PLAIN, ...TASKS],
  async ({ a }) => {
    await a.call('select', 'alpha', 'golf')
    await a.do(() => ed.editor.commands.toggleKind('bullet'))
  },
  [
    () => {
      ed.editor.view.dispatch(ed.editor.state.tr.setNodeAttribute(ed.find('eggs') - 1, 'checked', true))
    },
  ],
  [one, two, three, 'check|milk', 'check!|eggs', 'check|bread'],
  [one.replace('text', 'bullet'), two.replace('text', 'bullet'), three, 'check|milk', 'check!|eggs', 'check|bread'],
)
step(
  'a paste of three lines is one step',
  PLAIN,
  async ({ a }) => {
    await a.call('caret', 'bravo')
    await a.type('x')
    await a.call('paste', { 'text/plain': '1\n2\n3' })
  },
  type('alpha', ' zulu'),
  ['text|alpha zulu bravox charlie delta', two, three],
  ['text|alpha zulu bravox1', 'text|2', 'text|3 charlie delta', two, three],
)
step(
  'only the last burst of typing',
  PLAIN,
  async ({ a }) => {
    await a.call('caret', 'bravo')
    await a.type(' one')
    await pause()
    await a.type(' two')
  },
  null,
  ['text|alpha bravo one charlie delta', two, three],
  ['text|alpha bravo one two charlie delta', two, three],
)

inRoom("nothing of one's own: undo changes nothing", PLAIN, async (room) => {
  await room.a.call('caret', 'bravo')
  await room.fromB(...type('alpha', ' zulu'))
  await room.a.key(UNDO)
  await sleep(20)
  is('text', (await room.a.texts())[0], 'alpha zulu bravo charlie delta')
})
inRoom('my text was deleted by somebody: undo and redo change nothing for them', PLAIN, async (room) => {
  await room.a.call('caret', 'bravo')
  await room.a.type(' mine')
  await room.sync(room.a)
  await room.sync(room.b)
  await room.fromB(() => {
    ed.select(' mine')
    ed.editor.commands.deleteSelection()
  })
  await room.a.key(UNDO)
  await sleep(20)
  await room.a.key(REDO)
  await sleep(20)
  is('text', (await room.a.texts())[0], 'alpha bravo charlie delta')
})
inRoom('somebody typed, unseen, in a range I deleted; then I undo', PLAIN, async (room) => {
  await room.b.do(...type('charlie', ' zulu'))
  await room.a.call('select', 'bravo', 'delta')
  await room.a.key('Backspace')
  await room.settle()
  await room.a.key(UNDO)
  await sleep(20)
  await room.settle()
  const text = (await room.b.texts())[0]
  for (const w of ['alpha', 'bravo', 'charlie', 'zulu', 'delta']) is(w, count(text, w), 1)
  return { text }
})
inRoom('the selection comes back with the text', PLAIN, async (room) => {
  await room.a.call('select', 'bravo', 'charlie')
  await room.a.type('new')
  await room.fromB(...type('alpha', ' zulu'))
  await room.a.key(UNDO)
  await sleep(20)
  const { inside, browserAgrees } = await room.a.call('where')
  is('selection', { inside, browserAgrees }, { inside: 'bravo charlie', browserAgrees: true })
})
inRoom('both delete the same word unseen, then both undo unseen', PLAIN, async (room) => {
  for (const p of [room.a, room.b]) {
    await p.call('select', 'charlie')
    await p.key('Backspace')
  }
  await room.settle()
  for (const p of [room.a, room.b]) await p.key(UNDO)
  await sleep(20)
  await room.settle()
  is('charlie', count((await room.a.texts())[0], 'charlie'), 1)
})
inRoom('both delete the same word unseen, then undo one after the other, seeing each other', PLAIN, async (room) => {
  for (const p of [room.a, room.b]) {
    await p.call('select', 'charlie')
    await p.key('Backspace')
  }
  for (const p of [room.a, room.b]) {
    await room.settle()
    await p.key(UNDO)
    await sleep(20)
  }
  await room.settle()
  is('charlie', count((await room.a.texts())[0], 'charlie'), 1)
})
inRoom('the undo of the menu bar (beforeinput historyUndo)', PLAIN, async (room) => {
  await room.a.call('caret', 'bravo')
  await room.a.type(' mine')
  await room.a.do(() =>
    ed.editor.view.dom.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true }),
    ),
  )
  await sleep(20)
  is('text', (await room.a.texts())[0], 'alpha bravo charlie delta')
})
