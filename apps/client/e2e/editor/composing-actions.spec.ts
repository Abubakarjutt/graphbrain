import { L, inRoom, is, PLAIN, sleep, type, type Someone } from './room'

// Everything a person can do in the middle of a composition, with a row of somebody else that arrives before or
// after it, in each place that matters. No text may be lost or doubled, and rows wait exactly as long as the
// browser composes.

type Act = (a: Someone) => Promise<unknown>
const click =
  (name: string): Act =>
  (a) =>
    a.page.getByRole('button', { name, exact: true }).click()
const key =
  (key: string): Act =>
  (a) =>
    a.key(key)
const all =
  (...acts: Act[]): Act =>
  async (a) => {
    for (const act of acts) await act(a)
  }
const wait: Act = () => sleep(300)
const editable =
  (value: boolean): Act =>
  (a) =>
    a.do((value) => void ed.editor.setEditable(value, false), value)
const blur: Act = (a) => a.do(() => (document.activeElement as HTMLElement).blur())
const clickLine =
  (n: number): Act =>
  (a) =>
    a.page.locator('.ProseMirror p').nth(n).click()
const tick: Act = (a) => a.page.locator('.ProseMirror input[type=checkbox]').click()
const undo: Act = (a) => a.do(() => void ed.editor.commands.undo())
const redo: Act = (a) => a.do(() => void ed.editor.commands.redo())
const caret =
  (word: string): Act =>
  (a) =>
    a.call('caret', word)
const insertBehind =
  (word: string): Act =>
  (a) =>
    a.do((word) => void ed.editor.commands.insertContentAt(ed.find(word, true), 'w'), word)
const [bold, bullet] = [click('Bold'), click('Bulleted list')]

const SEED = [...PLAIN, ...L('check', 'milk')]
const LINES = SEED.map(({ text }) => text)
const first = (text: string) => [text, ...LINES.slice(1)]

/** The browser goes on composing: "ni" becomes 你好. */
const GOES_ON: Record<string, Act> = {
  nothing: async () => {},
  bold,
  'bold twice': all(bold, bold),
  'bold, italic': all(bold, click('Italic')),
  code: click('Code'),
  'bulleted list': bullet,
  heading: click('Heading'),
  'code block': click('Code block'),
  checklist: click('Checklist'),
  indent: click('Indent more'),
  'bold, bulleted list': all(bold, bullet),
  'bulleted list, bold': all(bullet, bold),
  'undo, which does nothing then': undo,
  'undo with the keys': key('ControlOrMeta+z'),
  'ticking a box': tick,
  'ticking it twice': all(tick, wait, tick),
  'bold, ticking a box': all(bold, tick),
  'a click in another line': clickLine(1),
  'bold, a click in another line': all(bold, clickLine(1)),
  'the cursor set elsewhere': caret('juliet'),
  'bold, the cursor set elsewhere': all(bold, caret('juliet')),
  Shift: key('Shift'),
  'bold, Shift': all(bold, key('Shift')),
  ArrowLeft: key('ArrowLeft'),
  Escape: key('Escape'),
}
/** The browser drops the composition, whether it says so or not. What the lines are then. */
const DROPS: Record<string, [act: Act, lines: string[]]> = {
  'bold, undo': [all(bold, click('Undo')), first('alpha bravop charlie delta')],
  'bold, undo with the keys': [all(bold, key('ControlOrMeta+z')), first('alpha bravop charlie delta')],
  'bold, undo, redo': [all(bold, undo, wait, redo), first('alpha bravopni charlie delta')],
  'bold, undo, a click in another line': [all(bold, undo, clickLine(1)), first('alpha bravop charlie delta')],
  'code, undo': [all(click('Code'), click('Undo')), first('alpha bravop charlie delta')],
  'bold, bulleted list, undo': [all(bold, bullet, click('Undo')), first('alpha bravop charlie delta')],
  Enter: [key('Enter'), ['alpha bravopni', ' charlie delta', ...LINES.slice(1)]],
  'bold, Enter': [all(bold, key('Enter')), ['alpha bravopni', ' charlie delta', ...LINES.slice(1)]],
  Backspace: [key('Backspace'), first('alpha bravopn charlie delta')],
  'bold, Backspace': [all(bold, key('Backspace')), first('alpha bravopn charlie delta')],
  'a letter that is not composed': [(a) => a.type('q'), first('alpha bravopniq charlie delta')],
  'text put in elsewhere': [
    insertBehind('hotel'),
    ['alpha bravopni charlie delta', 'echo foxtrot golf hotelw', ...LINES.slice(2)],
  ],
  'the link form, which takes the focus': [click('Link'), first('alpha bravopni charlie delta')],
  'leaving the editor': [blur, first('alpha bravopni charlie delta')],
  'bold, leaving the editor': [all(bold, blur), first('alpha bravopni charlie delta')],
  'bold, undo, leaving the editor': [all(bold, undo, blur), first('alpha bravop charlie delta')],
  'only reading, and writing again': [
    all(editable(false), wait, editable(true)),
    first('alpha bravopni charlie delta'),
  ],
  'the same at once': [
    (a) =>
      a.do(() => {
        ed.editor.setEditable(false, false)
        ed.editor.setEditable(true, false)
      }),
    first('alpha bravopni charlie delta'),
  ],
  'bold, only reading, and writing again': [
    all(bold, editable(false), wait, editable(true)),
    first('alpha bravopni charlie delta'),
  ],
}

const ROWS = { 'before it': 'alpha', 'right behind it': 'bravo', 'in another line': 'juliet' }
for (const name of [...Object.keys(GOES_ON), ...Object.keys(DROPS)])
  for (const [where, word] of Object.entries(ROWS))
    for (const when of ['before', 'after'])
      inRoom(
        `${name}; a row ${where}, ${when} that`,
        SEED,
        async (room) => {
          const { a } = room
          await a.call('caret', 'bravo')
          await a.type('p')
          await sleep(550) // so that undo has a step of its own for it
          await a.do(() => {
            ed.starts = 0
            ed.editor.view.dom.addEventListener('compositionstart', () => ed.starts++)
          })
          const [act, lines] = DROPS[name] ?? [GOES_ON[name]!, null]
          await a.compose('ni')
          if (when === 'before') await room.fromB(...type(word, ' zulu'))
          await act(a)
          if (when === 'after') await room.fromB(...type(word, ' zulu'))
          await sleep(250)
          is('rows wait', await a.do(() => ed.binding.waiting), !lines)
          if (!lines) {
            await a.compose('nihao')
            is('compositions', await a.do(() => ed.starts), 1)
            await a.composed('你好')
            await a.type('x')
            await room.settle()
          }
          const texts = await a.texts()
          is('rows', texts.join('\n').split(' zulu').length, 2)
          is(
            'lines',
            texts.map((text) => text.replace(' zulu', '')),
            lines ?? first('alpha bravop你好x charlie delta'),
          )
        },
        { only: 'chromium', whole: true },
      )
