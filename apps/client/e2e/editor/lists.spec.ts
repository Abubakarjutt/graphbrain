import { expect, test } from '@playwright/test'
import { inRoom, is, keys, L, PLAIN, REDO, Room, sleep, type, UNDO, type Someone } from './room'

// What the proofs did not have: lists by typing, numbers, copying out, the look, the toolbar, the way out.

const EMPTY = L('text', '')
const START = async (room: Room) => {
  await room.a.do(() => ed.setSelection(1))
  return room.a
}
keys(
  '"- " and "1. " make lists, also while somebody types elsewhere',
  L('text', '', 'other'),
  async (a, room) => {
    await START(room)
    await a.type('- one')
    await room.fromB(...type('other', ' zulu'))
    await a.key('Enter')
    await a.type('two')
    await a.key('Enter')
    await a.key('Enter')
    await a.type('1. first')
    await a.key('Enter')
    await a.type('second')
  },
  ['bullet|one', 'bullet|two', 'number|first', 'number|second', 'text|other zulu'],
)
keys(
  'Backspace right after "- " gives it back',
  EMPTY,
  async (a, room) => {
    await START(room)
    await a.type('- ')
    is('list', await a.shape(), ['bullet|'])
    await a.key('Backspace')
    is('back', await a.shape(), ['text|- '])
    await a.type('x')
  },
  ['text|- x'],
)
keys(
  'undo after "- " takes back the list, and not the typing before',
  EMPTY,
  async (a, room) => {
    await START(room)
    await a.type('- ')
    await a.key(UNDO)
    await sleep(30)
    is('undone', await a.shape(), ['text|-']) // the space became the list, it was never in the text
    await a.key(REDO)
    await sleep(30)
  },
  ['bullet|'],
)
keys(
  'in code, and behind other text, they are characters',
  [...L('code', 'x'), ...L('text', 'y')],
  async (a) => {
    await a.call('caret', 'x', false)
    await a.type('- ')
    await a.call('caret', 'y')
    await a.type(' - 1. ')
  },
  ['code|- x', 'text|y - 1. '],
)

inRoom(
  'numbers count for each indent, and follow what somebody else adds',
  [
    ...L('number', 'a', 'b'),
    { kind: 'number', indent: 1, text: 'b1' },
    ...L('number', 'c'),
    ...L('text', 'end'),
    ...L('number', 'again'),
  ],
  async (room) => {
    const numbers = () =>
      room.a.do(() =>
        [...document.querySelectorAll<HTMLElement>('.ProseMirror > div')].map((el) => el.dataset.number ?? ''),
      )
    is('numbers', await numbers(), ['1', '2', '1', '3', '', '1'])
    await room.fromB(() => {
      ed.caret('a')
      ed.editor.commands.splitLine()
    })
    is('one more', await numbers(), ['1', '2', '3', '1', '4', '', '1'])
  },
)

inRoom(
  'copied to other apps as real lists, and pasted here as it was',
  [
    ...L('heading', 'title'),
    ...L('bullet', 'a'),
    { kind: 'bullet', indent: 1, text: 'a1' },
    ...L('number', 'one', 'two'),
    ...L('code', 'x', '  y'),
  ],
  async (room) => {
    const { a } = room
    await a.do(() => ed.editor.chain().focus().selectAll().run())
    const data = await a.call('copy')
    const outline = await a.do((html) => {
      const tags = (el: Element): string =>
        `${el.localName}${el.children.length ? `(${[...el.children].map(tags).join(' ')})` : ''}`
      return [...new DOMParser().parseFromString(html, 'text/html').body.children].map(tags)
    }, data['text/html']!)
    is('elements', outline, ['h2', 'ul(li(p ul(li(p))))', 'ol(li(p) li(p))', 'pre(code(span span))'])
    is('plain text', data['text/plain'], 'title\na\na1\none\ntwo\nx\n  y')
    const before = await a.shape()
    await a.key('Backspace')
    await a.call('paste', data)
    is('pasted', await a.shape(), before)
  },
)

inRoom(
  'code lines are one block',
  [...L('text', 'before'), ...L('code', 'a', 'b', 'c'), ...L('text', 'after')],
  async ({ a }) => {
    const boxes = await a.do(() =>
      [...document.querySelectorAll('.ProseMirror > [data-kind=code]')].map((el) => {
        const { borderTopWidth, borderBottomWidth, borderTopLeftRadius, borderBottomLeftRadius } = getComputedStyle(el)
        const { top, bottom } = el.getBoundingClientRect()
        return { top, bottom, edges: [borderTopWidth, borderTopLeftRadius, borderBottomWidth, borderBottomLeftRadius] }
      }),
    )
    is(
      'edges',
      boxes.map(({ edges }) => edges),
      [
        ['1px', '6px', '0px', '0px'],
        ['0px', '0px', '0px', '0px'],
        ['0px', '0px', '1px', '6px'],
      ],
    )
    expect(Math.abs(boxes[0]!.bottom - boxes[1]!.top) + Math.abs(boxes[1]!.bottom - boxes[2]!.top)).toBeLessThan(0.1)
  },
)

/** Notes what must not happen to somebody who composes: a row let in, or the focus taken away. */
const watch = (a: Someone) =>
  a.do(() => {
    const seen: string[] = []
    ed.doc.on('update', (_: Uint8Array, origin: unknown) => {
      if (origin === 'row') seen.push(ed.editor.view.composing ? 'row during' : 'row between')
    })
    ed.editor.view.dom.addEventListener('blur', () => seen.push('blur'))
    Object.assign(globalThis, { seen })
  })
const seen = (a: Someone) => a.do(() => (globalThis as unknown as { seen: string[] }).seen)

inRoom(
  'composing past the limit is left alone; the first moment without it lets the changes of others in',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await watch(a)
    await a.compose('n')
    await room.fromB(...type('juliet', ' zulu'))
    for (let i = 0; i < 15; i++) {
      await a.compose(i % 2 ? 'ni' : 'nih')
      await sleep(80)
    }
    is('while composing', [await seen(a), (await a.texts())[2]], [[], 'india juliet'])
    await a.composed('你好')
    await a.type('x')
    is('after', [await seen(a), (await a.texts())[2]], [['row between'], 'india juliet zulu'])
    await room.settle()
    is('text', (await room.b.texts())[0], 'alpha bravo你好x charlie delta')
  },
  { only: 'chromium', maxWait: 500 },
)
inRoom(
  'no key is lost around the limit',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await watch(a)
    await a.compose('ni')
    await room.fromB(...type('juliet', ' zulu'))
    await a.composed('你')
    let typed = ''
    const next = () => (typed += String.fromCharCode(97 + (typed.length % 26))).at(-1)!
    for (let round = 0; round < 8; round++) {
      // The keys come right around the limit of 200 ms.
      const char = next()
      await a.compose(char)
      await room.fromB(...type('india', '!'))
      await sleep(150 + round * 10)
      await a.cdp!.send('Input.insertText', { text: char })
      for (let i = 0; i < 6; i++) await a.type(next())
    }
    await room.settle()
    is('text', (await room.b.texts())[0], `alpha bravo你${typed} charlie delta`)
    expect(await seen(a)).not.toContain('blur')
  },
  { only: 'chromium', maxWait: 200 },
)
// A click on Bold makes ProseMirror end the composition for itself. The browser goes on with it.
for (const [side, word, text, want] of [
  ['before the caret', 'alpha', ' zulu', 'alpha zulu bravo你好x charlie delta'],
  ['behind the caret', 'charlie', ' zulu', 'alpha bravo你好x charlie zulu delta'],
] as const)
  for (const late of [false, true])
    inRoom(
      `Bold is clicked while composing; a change ${side} on the line, from ${late ? 'after' : 'before'} the click`,
      PLAIN,
      async (room) => {
        const { a } = room
        await a.call('caret', 'bravo')
        await watch(a)
        await a.compose('ni')
        if (!late) await room.fromB(...type(word, text))
        await a.page.getByRole('button', { name: 'Bold', exact: true }).click()
        if (late) await room.fromB(...type(word, text))
        await sleep(400)
        is('while composing', await seen(a), [])
        await a.compose('nih')
        await sleep(200)
        await a.compose('nihao')
        await a.composed('你好')
        await a.type('x')
        await room.settle()
        is('A has', (await a.texts())[0], want)
        is('B has', (await room.b.texts())[0], want)
      },
      { only: 'chromium', whole: true },
    )
inRoom(
  'a command splits the line while composing: the browser drops the composition, and changes arrive soon',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await a.compose('ni')
    await room.fromB(...type('charlie', ' zulu'))
    is('held', (await a.texts())[0], 'alpha bravoni charlie delta')
    await a.do(() => void ed.editor.commands.splitLine())
    await sleep(400)
    is('let in', (await a.texts()).slice(0, 2), ['alpha bravoni', ' charlie zulu delta'])
    await a.type('x')
    await room.settle()
    is('typed', (await room.b.texts()).slice(0, 2), ['alpha bravoni', 'x charlie zulu delta'])
  },
  { only: 'chromium' },
)
inRoom(
  'an edit beside the composed text does not end the composition',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await watch(a)
    await a.compose('ni')
    await room.fromB(...type('juliet', ' zulu'))
    await a.page.getByRole('button', { name: 'Bulleted list', exact: true }).click()
    await sleep(400)
    is('held', [await seen(a), (await a.texts()).at(-1)], [[], 'india juliet'])
    await a.compose('nihao')
    await a.composed('你好')
    await room.settle()
    is('line', (await room.b.shape())[0], 'bullet|alpha bravo你好 charlie delta')
  },
  { only: 'chromium', whole: true },
)

test('closing the editor during a composition loses neither side', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'Playwright has no way to drive an input method here')
  const room = await Room.open(browser, PLAIN)
  const { a, b } = room
  await a.call('caret', 'bravo')
  await a.compose('ni')
  await room.fromB(...type('juliet', ' zulu'))
  is('nothing to send yet', await a.call('take'), null)
  await a.do(() => ed.editor.destroy())
  await room.sync(a)
  await room.sync(b)
  is('B has', await b.texts(), ['alpha bravoni charlie delta', 'echo foxtrot golf hotel', 'india juliet zulu'])
  is('A has', await a.do(() => ed.text.toString().includes('zulu')), true)
  is('errors', [await a.do(() => ed.errors), room.crash], [[], undefined])
  await room.close()
})

inRoom(
  'the toolbar keeps the cursor in the text, and Undo takes back what it did',
  PLAIN,
  async (room) => {
    const { a } = room
    const button = (name: string) => a.page.getByRole('button', { name, exact: true })
    const pause = () => sleep(600) // quicker, it is one step of undo
    await a.call('select', 'bravo')
    await button('Bold').click()
    await expect(button('Bold')).toHaveAttribute('aria-pressed', 'true')
    await pause()
    await button('Numbered list').click()
    await pause()
    await a.key('ArrowRight')
    await a.type('!')
    is('formatted', (await a.shape())[0], 'number|alpha <bold:bravo!> charlie delta')
    for (let i = 0; i < 3; i++) await button('Undo').click()
    await expect(button('Undo')).toHaveAttribute('aria-disabled', 'true')
    is('undone', (await a.shape())[0], 'text|alpha bravo charlie delta')
  },
  { whole: true },
)

inRoom(
  'a link, with the keyboard only',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('select', 'bravo')
    await a.key('Escape')
    await a.key('Shift+Tab')
    await expect(a.page.getByRole('button', { name: 'Bold', exact: true })).toBeFocused()
    for (let i = 0; i < 3; i++) await a.key('ArrowRight')
    await a.key('Enter')
    await expect(a.page.getByRole('textbox', { name: 'Address' })).toBeFocused()
    await a.type('example.com')
    await a.key('Enter')
    is('link', (await a.shape())[0], 'text|alpha <link=https://example.com:bravo> charlie delta')
    await expect(a.page.getByRole('textbox', { name: 'Description' })).toBeFocused()
  },
  { whole: true },
)

inRoom(
  'Escape and then Tab leaves; Tab alone indents',
  PLAIN,
  async (room) => {
    const { a } = room
    const text = a.page.getByRole('textbox', { name: 'Description' })
    await a.do(() => {
      const after = document.createElement('button')
      after.textContent = 'after'
      document.body.append(after)
    })
    await a.call('caret', 'juliet')
    await a.key('Tab')
    is('indented', (await a.shape())[2], 'text1|india juliet')
    await a.key('Escape')
    await a.key('Tab')
    await expect(text).not.toBeFocused()
    is('not again', (await a.shape())[2], 'text1|india juliet')
  },
  { whole: true },
)

test('how it looks', async ({ browser }, info) => {
  const room = await Room.open(
    browser,
    [
      ...L('heading', 'Plan'),
      ...L('text', 'Ask @Ann about it'),
      ...L('bullet', 'one'),
      { kind: 'bullet', indent: 1, text: 'in' },
      ...L('number', 'first', 'second'),
      { kind: 'check', checked: true, text: 'done' },
      ...L('check', 'open'),
      ...L('code', 'if (x) {', '  y()', '}'),
      ...L('text', 'end'),
    ],
    { people: 1, whole: true },
  )
  await room.a.call('select', 'one')
  await info.attach('editor', {
    body: await room.a.page.screenshot({ path: info.outputPath('editor.png') }),
    contentType: 'image/png',
  })
  await room.close()
})
