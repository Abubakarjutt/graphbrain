import { count, inRoom, is, L, PLAIN, sleep, TASKS, type, type Someone } from './room'

const into = (name: string, data: Record<string, string>, want: string[], { seed = PLAIN, at = 'bravo' } = {}) =>
  inRoom(name, seed, async (room) => {
    await room.a.call('caret', at)
    await room.b.do(...type(seed.at(-1)!.text.split(' ')[0], ' zulu')) // unseen by A when it pastes
    await room.a.call('paste', data)
    await room.settle()
    is(
      'lines',
      (await room.a.shape()).map((l) => l.replace(' zulu', '')),
      want,
    )
    is('remote text', count((await room.a.texts()).join(), 'zulu'), 1)
    await room.a.type('!')
    await room.settle()
  })
const rest = PLAIN.slice(1).map((l) => `text|${l.text}`)
into('plain text', { 'text/plain': ' new words' }, ['text|alpha bravo new words charlie delta', ...rest])
into('several lines of plain text, one of them empty, Windows line ends', { 'text/plain': 'x\r\n\r\ny' }, [
  'text|alpha bravox',
  'text|',
  'text|y charlie delta',
  ...rest,
])
into(
  'several lines of plain text in a list',
  { 'text/plain': 'x\ny' },
  ['check|milkx', 'check|y', 'check|eggs', 'check|bread'],
  { seed: TASKS, at: 'milk' },
)
into(
  'formatted text in a line',
  {
    'text/html': '<meta charset="utf-8"><b>bold</b> and <a href="https://example.com/a">link</a>',
    'text/plain': 'bold and link',
  },
  ['text|alpha bravo<bold:bold> and <link=https://example.com/a:link> charlie delta', ...rest],
)
const html = (name: string, source: string, want: string[]) =>
  inRoom(name, L('text', 'one', '', 'two'), async (room) => {
    await room.a.call('caret', 'one')
    await room.a.key('ArrowDown')
    await sleep(50) // the empty line
    await room.b.do(...type('two', ' zulu'))
    await room.a.call('paste', { 'text/html': source, 'text/plain': 'the plain version' })
    await room.settle()
    is('lines', await room.a.shape(), ['text|one', ...want, 'text|two zulu'])
  })
html(
  'a web page: headings, nested lists, numbers, code, a quote',
  `<html><body><!--StartFragment--><h2>Title <em>x</em></h2>
  <p>Some   <strong>text</strong>
  here</p><ul><li>a<ul><li>a1</li><li><p>a2</p></li></ul></li><li>b</li></ul><ol><li>n1</li><li>n2</li></ol>
  <pre><code>if (x) {\n  y()\n\n}</code></pre><blockquote><p>quoted</p></blockquote><!--EndFragment--></body></html>`,
  [
    'heading|Title <italic:x>',
    'text|Some <bold:text> here',
    'bullet|a',
    'bullet1|a1',
    'bullet1|a2',
    'bullet|b',
    'number|n1',
    'number|n2',
    'code|if (x) {',
    'code|  y()',
    'code|',
    'code|}',
    'text|quoted',
  ],
)
html(
  'Google Docs: everything in a <b>, lists nested beside their item',
  `<meta charset='utf-8'><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700">Bold</span><span style="font-weight:400"> not</span></p><ul><li dir="ltr" aria-level="1"><p dir="ltr"><span>top</span></p></li><ul><li dir="ltr" aria-level="2"><p><span>below</span></p></li></ul></ul></b><br class="Apple-interchange-newline">`,
  ['text|<bold:Bold> not', 'bullet|top', 'bullet1|below'],
)
html(
  'GitHub: a checklist',
  `<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked> done</li><li class="task-list-item"><input type="checkbox"> open</li></ul>`,
  ['check!|done', 'check|open'],
)
html(
  'another Tiptap editor: its own nested lists',
  `<ul data-type="taskList" data-pm-slice="2 2 []"><li data-checked="true" data-type="taskItem"><label><input type="checkbox" checked="checked"><span></span></label><div><p>done</p></div></li><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p>open</p></div></li></ul>`,
  ['check!|done', 'check|open'],
)
html(
  'a table, line breaks, a script and an unsafe link',
  `<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table><div>x<br>y</div><script>globalThis.hacked = 1</script><p><a href="javascript:alert(1)">bad</a></p>`,
  ['text|a b', 'text|c d', 'text|x', 'text|y', 'text|bad'],
)
inRoom(
  'copy in this editor and paste: kinds, ticks, indents and marks stay',
  [
    { kind: 'check', checked: true, text: 'milk' },
    { kind: 'number', indent: 2, text: 'eggs ham' },
    { kind: 'code', text: '  a  b' },
    { kind: 'text', text: '' },
  ],
  async (room) => {
    const { a } = room
    await a.call('select', 'ham')
    await a.key('ControlOrMeta+b')
    const before = (await a.shape()).slice(0, 3)
    await a.do(() => {
      ed.editor.commands.setTextSelection({ from: 1, to: ed.find('  a  b', true) })
    })
    const data = await a.call('copy')
    await a.do(() => {
      ed.editor.commands.setTextSelection(ed.editor.state.doc.content.size - 1)
    })
    await a.call('paste', data)
    is('lines', await a.shape(), [...before, ...before])
  },
)
inRoom('pasting over a selection in which somebody types meanwhile', PLAIN, async (room) => {
  await room.a.call('select', 'charlie', 'foxtrot')
  await room.b.do(...type('delta', ' zulu'))
  await room.a.call('paste', { 'text/plain': 'x\ny' })
  await room.settle()
  const all = (await room.a.texts()).join('\n')
  is(
    'words',
    ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'zulu'].map((w) => count(all, w)),
    [1, 1, 0, 0, 0, 0, 1, 1],
  )
  return { all }
})
inRoom('both paste a list at the same place, unseen', PLAIN, async (room) => {
  for (const [p, x] of [
    [room.a, 'x'],
    [room.b, 'y'],
  ] as [Someone, string][]) {
    await p.call('caret', 'delta')
    await p.key('Enter')
    await p.call('paste', { 'text/html': `<ul><li>${x}one</li><li>${x}two</li><li>${x}three</li></ul>` })
  }
  await room.settle()
  const lines = await room.a.shape()
  for (const w of ['xone', 'xtwo', 'xthree', 'yone', 'ytwo', 'ythree'])
    is(w, lines.filter((l) => l === `bullet|${w}`).length, 1)
  return { lines }
})
// From an emoji picker or dictation: no key, so the browser would change the page itself, and it loses some.
inRoom(
  'text without a key over the end of a line, before a mention',
  [...L('bullet', 'alpha', 'bravo'), ...L('text', '@Ann charlie')],
  async (room) => {
    const { a } = room
    await a.do(() => ed.setSelection(ed.find('pha'), ed.find('@Ann')))
    await room.b.do(...type('charlie', ' zulu')) // unseen
    await a.insert('😀')
    is('lines', await a.shape(), ['bullet|al😀[@Ann] charlie'])
  },
)
// Elements that load something run their handlers even outside the page, if they belong to its document.
const HOSTILE = [
  '<img src="x" onerror="hacked=1">',
  '<video src="x" onerror="hacked=2">v</video>',
  '<video><source src="x" onerror="hacked=3">v</video>',
  '<audio src="x" onerror="hacked=4">v</audio>',
  '<svg onload="hacked=5"><text>v</text></svg>',
  '<b onclick="hacked=6"><img src="x" onerror="hacked=7">bold</b>',
].join('')
for (const [how, attributes] of [
  ['a page', ''],
  ['a page that says it was copied here', ' data-line data-kind="text" data-pm-slice="1 1 []"'],
])
  inRoom(`script in ${how} does not run`, L('text', 'one'), async ({ a }) => {
    await a.call('caret', 'one')
    await a.call('paste', { 'text/html': `<p${attributes}>x${HOSTILE}</p>` })
    await sleep(500) // the errors come when loading has failed
    is('script', await a.do(() => globalThis.hacked ?? null), null)
    is('lines', await a.shape(), ['text|onex<bold:bold>'])
    is('elements', await a.page.locator('.ProseMirror').locator('img, video, audio, svg').count(), 0)
  })
