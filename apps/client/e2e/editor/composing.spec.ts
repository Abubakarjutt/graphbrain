import { count, inRoom, is, PLAIN, sleep, type, type Remote } from './room'

const KEYS: Record<string, [steps: string[], final: string]> = {
  'Chinese (n, ni, nihao, 你好)': [['n', 'ni', 'nih', 'niha', 'nihao'], '你好'],
  'Japanese (か, かん, 漢字)': [['k', 'か', 'かn', 'かん', 'かんじ', '漢字'], '漢字'],
  'a dead key (´, é)': [['´'], 'é'],
}
const places: Record<string, [Remote, string[]?]> = {
  'in another line': [...type('juliet', ' zulu')],
  'before it in the same line': [...type('alpha', ' zulu')],
  'right behind it': [...type('bravo', ' zulu')],
  'Enter in the same line': [
    () => {
      ed.caret('alpha')
      ed.editor.commands.splitLine()
      ed.editor.commands.insertContent({ type: 'text', text: 'zulu' })
    },
  ],
  'the line becomes a checklist item': [
    () => {
      ed.caret('delta')
      ed.editor.commands.insertContent({ type: 'text', text: ' zulu' })
      ed.editor.commands.toggleKind('check')
    },
  ],
  'the word before it is deleted': [
    () => {
      ed.select('alpha')
      ed.editor.commands.deleteSelection()
      ed.caret('delta')
      ed.editor.commands.insertContent({ type: 'text', text: 'zulu' })
    },
  ],
}
for (const [method, [steps, final]] of Object.entries(KEYS))
  for (const [where, [f, arg]] of Object.entries(places))
    inRoom(
      `${method}; remote: ${where}`,
      PLAIN,
      async (room) => {
        const { a } = room
        await a.call('caret', 'bravo')
        await a.type('<')
        for (const [i, text] of steps.entries()) {
          await a.compose(text)
          if (i === Math.floor((steps.length - 1) / 2)) await room.fromB(f, arg)
        }
        await a.cdp!.send('Input.insertText', { text: final })
        await a.type('>')
        await sleep(150)
        await room.settle()
        const text = (await room.b.texts()).join('\n')
        is('composed text', text.match(/<[^>]*>/)?.[0], `<${final}>`)
        is('remote text', count(text, 'zulu'), 1)
        for (const w of ['bravo', 'charlie', 'delta', 'echo', 'juliet']) is(w, count(text, w), 1)
        is(
          'leftovers',
          steps.filter((s) => s !== final && /^[a-z´]+$/.test(s) && s.length > 1 && text.includes(s)),
          [],
        )
      },
      { only: 'chromium' },
    )
inRoom(
  'a remote change at every step of the composition',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    for (const text of ['n', 'ni', 'nih', 'niha', 'nihao']) {
      await a.compose(text)
      await room.fromB(...type('alpha', 'z'))
      is('held', (await a.texts())[0].startsWith('alphaz'), false)
    }
    await a.cdp!.send('Input.insertText', { text: '你好' })
    await sleep(150)
    is('text', (await a.texts())[0], 'alphazzzzz bravo你好 charlie delta')
    is('cursor', (await a.call('where')).before.endsWith('你好'), true)
  },
  { only: 'chromium' },
)
inRoom(
  'cancelled composition',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await a.compose('ni')
    await room.fromB(...type('alpha', ' zulu'))
    await a.compose('')
    await sleep(150)
    is('text', (await a.texts())[0], 'alpha zulu bravo charlie delta')
  },
  { only: 'chromium' },
)
inRoom(
  'composing over a selection that spans two lines',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('select', 'charlie', 'foxtrot')
    await a.compose('ni')
    await sleep(20)
    await room.fromB(...type('golf', ' zulu'))
    await a.compose('nihao')
    await a.composed('你好')
    is('texts', await a.texts(), ['alpha bravo 你好 golf zulu hotel', 'india juliet'])
  },
  { only: 'chromium' },
)
inRoom(
  'composing in an empty line and in an empty description',
  null,
  async (room) => {
    const { a } = room
    await a.do(() => ed.editor.view.focus())
    await a.compose('ni')
    await sleep(20)
    await room.b.do(() => ed.editor.commands.insertContent({ type: 'text', text: 'zulu' }))
    await room.sync(room.b)
    await room.sync(a)
    await a.composed('你好')
    await room.settle()
    const text = (await a.texts()).join('|')
    is('both once', [count(text, '你好'), count(text, 'zulu'), text.includes('ni')], [1, 1, false])
    return { text }
  },
  { only: 'chromium' },
)
inRoom(
  'accent menu: the letter already typed is replaced (e, é)',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await a.type('e')
    await a.cdp!.send('Input.imeSetComposition', {
      text: 'é',
      selectionStart: 1,
      selectionEnd: 1,
      replacementStart: 11,
      replacementEnd: 12,
    })
    await room.fromB(...type('delta', ' zulu'))
    await a.composed('é')
    is('text', (await a.texts())[0], 'alpha bravoé charlie delta zulu')
  },
  { only: 'chromium' },
)
inRoom(
  'a slow composition is one step of undo',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    for (const text of ['n', 'ni', 'nihao']) {
      await a.compose(text)
      await sleep(600)
    }
    await a.composed('你好')
    is('typed', (await a.texts())[0], 'alpha bravo你好 charlie delta')
    await a.key('ControlOrMeta+z')
    await sleep(30)
    is('undone', (await a.texts())[0], 'alpha bravo charlie delta')
  },
  { only: 'chromium' },
)
inRoom(
  'emoji: insert, replace by one that shares half of it, families, remote changes between',
  PLAIN,
  async (room) => {
    const { a } = room
    await a.call('caret', 'bravo')
    await a.insert('😀')
    await room.fromB(...type('alpha', '😁'))
    await a.insert('👩‍👩‍👧')
    await room.fromB(...type('bravo', '🙂'))
    await a.key('Shift+ArrowLeft')
    await a.insert('👨‍👩‍👧')
    await a.call('select', '😀')
    await a.insert('😃')
    await sleep(20)
    const line = (await a.texts())[0]
    is('halves', /\ufffd/.test(line), false)
    is(
      'emoji',
      ['😁', '😃', '👨‍👩‍👧', '🙂', '😀', '👩‍👩'].map((e) => count(line, e)),
      [1, 1, 1, 1, 0, 0],
    )
  },
)
// WebKit has no way to drive an input method. This plays its events and changes the page as it would.
inRoom('simulated events (not a real input method): remote changes wait and nothing doubles', PLAIN, async (room) => {
  const { a } = room
  await a.call('caret', 'bravo')
  let [start, length] = [-1, 0]
  const play = async (event: string, data: string, text: string | null) => {
    start = await a.do(
      ([event, data, text, start, length]) => {
        const el = ed.editor.view.dom
        if (text !== null) {
          const sel = getSelection()!,
            node = sel.anchorNode as Text
          if (start < 0) start = sel.anchorOffset
          node.replaceData(start, length, text)
          sel.collapse(node, start + text.length)
        }
        el.dispatchEvent(new CompositionEvent(event, { data, bubbles: true }))
        return start
      },
      [event, data, text, start, length] as const,
    )
    length = text?.length ?? 0
  }
  await play('compositionstart', '', null)
  for (const text of ['n', 'ni', 'nihao']) {
    await play('compositionupdate', text, text)
    await sleep(20)
    await room.fromB(...type('alpha', 'z'))
  }
  is('held', (await a.texts())[0].startsWith('alphaz'), false)
  await play('compositionend', '你好', '你好')
  await sleep(200)
  is('text', (await a.texts())[0], 'alphazzz bravo你好 charlie delta')
})
