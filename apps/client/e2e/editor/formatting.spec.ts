import { count, inRoom, is, keys, L, PLAIN, TASKS, type, type Someone } from './room'

const [one, two, three] = PLAIN.map((l) => `text|${l.text}`)
keys(
  'bold and italic with keys, somebody types in the word',
  PLAIN,
  async (a, room) => {
    await a.call('select', 'bravo', 'charlie')
    await a.key('ControlOrMeta+b')
    await room.b.do(...type('bravo', ' zulu')) // unseen
    await a.call('select', 'charlie', 'delta')
    await a.key('ControlOrMeta+i')
  },
  ['text|alpha <bold:bravo zulu ><bold+italic:charlie><italic: delta>', two, three],
)
keys(
  'one makes bold what the other makes bold and link',
  PLAIN,
  async (a, room) => {
    await a.call('select', 'bravo', 'charlie')
    await a.key('ControlOrMeta+b')
    await room.b.call('select', 'charlie')
    await room.b.key('ControlOrMeta+b')
    await room.b.do(() => ed.editor.commands.setLink({ href: 'https://example.com' }))
  },
  ['text|alpha <bold:bravo ><bold+link=https://example.com:charlie> delta', two, three],
)
keys('two different links on the same word: one wins', PLAIN, async (a, room) => {
  for (const [p, x] of [
    [a, 'a'],
    [room.b, 'b'],
  ] as [Someone, string][]) {
    await p.call('select', 'charlie')
    await p.do((x) => ed.editor.commands.setLink({ href: `https://example.com/${x}` }), x)
  }
  await room.settle()
  const line = (await a.shape())[0]
  if (!/^text\|alpha bravo <link=https:\/\/example.com\/[ab]:charlie> delta$/.test(line)) throw new Error(line)
})
keys(
  'code and bold on the same word: both stay',
  PLAIN,
  async (a, room) => {
    await a.call('select', 'charlie')
    await a.key('ControlOrMeta+b')
    await room.b.call('select', 'charlie')
    await room.b.do(() => ed.editor.commands.toggleCode())
  },
  ['text|alpha bravo <bold+code:charlie> delta', two, three],
)
keys(
  'typing **bold** and a web address',
  L('text', 'x'),
  async (a, room) => {
    await a.call('caret', 'x')
    await a.type(' **so** https://example.com ')
    await room.settle()
  },
  ['text|x <bold:so> <link=https://example.com:https://example.com> '],
)
inRoom('a web address that somebody else types is not written again by the reader', PLAIN, async (room) => {
  await room.b.call('caret', 'juliet')
  await room.b.type(' https://example.com ')
  await room.sync(room.b)
  await room.sync(room.a)
  is('written by the reader', await room.a.call('take'), null)
})
keys(
  'Enter: at the end, in the middle, at the start of an item',
  TASKS,
  async (a) => {
    await a.call('caret', 'milk')
    await a.key('Enter')
    await a.type('ham')
    await a.call('caret', 'eg')
    await a.key('Enter')
    await a.call('caret', 'bread', false)
    await a.key('Enter')
  },
  ['check|milk', 'check|ham', 'check|eg', 'check|gs', 'check|', 'check|bread'],
)
keys(
  'Enter at the start of a ticked item: the tick stays with its text',
  [{ kind: 'check', checked: true, text: 'milk' }],
  async (a) => {
    await a.call('caret', 'milk', false)
    await a.key('Enter')
  },
  ['check|', 'check!|milk'],
)
keys(
  'Enter behind a heading gives text; Enter in an empty item leaves the list',
  [...L('heading', 'title'), ...L('bullet', 'a')],
  async (a) => {
    await a.call('caret', 'title')
    await a.key('Enter')
    await a.type('text')
    await a.call('caret', 'a')
    await a.key('Enter')
    await a.key('Tab')
    await a.key('Enter')
    await a.key('Enter')
    await a.type('out')
  },
  ['heading|title', 'text|text', 'bullet|a', 'text|out'],
)
keys(
  'Backspace at the start: kind, then indent, then join',
  [...L('text', 'a'), { kind: 'bullet', indent: 1, text: 'b' }],
  async (a) => {
    await a.call('caret', 'b', false)
    await a.key('Backspace')
    const first = await a.shape()
    await a.key('Backspace')
    const second = await a.shape()
    await a.key('Backspace')
    await a.type('-')
    if (JSON.stringify([first[1], second[1]]) !== '["text1|b","text|b"]')
      throw new Error(JSON.stringify([first, second]))
  },
  ['text|a-b'],
)
keys(
  'Backspace behind an empty line keeps this line what it is; Delete at the end joins',
  [...L('text', 'a', ''), ...L('text', 'b', 'c')],
  async (a) => {
    await a.call('caret', 'b', false)
    await a.key('Backspace')
    await a.call('caret', 'b')
    await a.key('Delete')
  },
  ['text|a', 'text|bc'],
)
keys(
  'Backspace at the very start and Delete at the very end do nothing',
  PLAIN,
  async (a) => {
    await a.call('caret', 'alpha', false)
    await a.key('Backspace')
    await a.call('caret', 'juliet')
    await a.key('Delete')
  },
  [one, two, three],
)
keys('select all, delete, and type again, while somebody types', PLAIN, async (a, room) => {
  await a.do(() => ed.editor.view.focus())
  await a.key('ControlOrMeta+a')
  await a.key('Backspace')
  await a.type('new')
  await room.b.do(...type('echo', ' zulu'))
  await room.settle()
  const all = (await a.texts()).join('|')
  if (
    count(all, 'new') !== 1 ||
    count(all, 'zulu') !== 1 ||
    all.length !== 'new|zulu'.length + (all.includes('|') ? 0 : -1) + 1
  )
    throw new Error(all)
})
keys(
  'Tab and Shift-Tab on several lines, somebody types in one',
  L('bullet', 'a', 'b', 'c'),
  async (a, room) => {
    await a.call('select', 'b', 'c')
    await a.key('Tab')
    await a.key('Tab')
    await a.key('Shift+Tab')
    await room.b.do(...type('b', ' zulu'))
  },
  ['bullet|a', 'bullet1|b zulu', 'bullet1|c'],
)
keys(
  'a click on the checkbox, while somebody types in the item and adds one behind it',
  TASKS,
  async (a, room) => {
    await a.call('caret', 'milk')
    await a.page.locator('input[type=checkbox]').nth(1).click()
    const { before } = await a.call('where')
    if (before !== 'milk') throw new Error(`the cursor moved: ${before}`)
    await room.b.call('caret', 'eggs')
    await room.b.type(' zulu')
    await room.b.key('Enter')
    await room.b.type('ham')
    await room.settle()
    if (!(await room.b.page.locator('input[type=checkbox]').nth(1).isChecked()))
      throw new Error('B does not see the tick')
  },
  ['check|milk', 'check!|eggs zulu', 'check|ham', 'check|bread'],
)
keys('both press Enter at the end of the same item and type', TASKS, async (a, room) => {
  for (const [p, w] of [
    [a, 'xray'],
    [room.b, 'yankee'],
  ] as [Someone, string][]) {
    await p.call('caret', 'eggs')
    await p.key('Enter')
    await p.type(w)
  }
  await room.settle()
  const lines = (await a.shape()).sort()
  if (
    JSON.stringify(lines) !==
    JSON.stringify(['milk', 'eggs', 'bread', 'xray', 'yankee'].map((w) => `check|${w}`).sort())
  )
    throw new Error(JSON.stringify(lines))
})
keys(
  'a row from a newer app: unknown kind, mark and attribute',
  PLAIN,
  async (a, room) => {
    await room.b.do(() => {
      const { text, ends, kinds } = ed.binding
      ed.doc.transact(() => {
        kinds.set(`${ends[1]}:kind`, 'callout')
        kinds.set(`${ends[1]}:indent`, 99)
        kinds.set(`${ends[1]}:colour`, 'red')
        text.format(0, 5, { highlight: true })
      }, 'newer')
    })
    await room.sync(room.b)
    await room.sync(a)
    await a.call('caret', 'echo')
    await a.type('!')
    await room.settle()
    if (
      !(await room.b.do(
        () =>
          ed.binding.kinds.get(`${ed.binding.ends[1]}:kind`) === 'callout' &&
          ed.binding.kinds.get(`${ed.binding.ends[1]}:colour`) === 'red' &&
          JSON.stringify(ed.binding.text.toDelta()[0].attributes) === '{"highlight":true}',
      ))
    )
      throw new Error('what this app does not know was overwritten')
  },
  [one, 'text8|echo! foxtrot golf hotel', three],
)
