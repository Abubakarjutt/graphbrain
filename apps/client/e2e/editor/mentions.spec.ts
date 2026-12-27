import { count, is, keys, L, PLAIN, REDO, sleep, type, UNDO, type Remote, type SeedLine, type Someone } from './room'

const M = L('text', 'alpha @Ann bravo', '@Bob charlie', 'delta @Cid')
const [one, two, three] = ['text|alpha [@Ann] bravo', 'text|[@Bob] charlie', 'text|delta [@Cid]']
const soon = () => sleep(30)
const [p1, p2, p3] = PLAIN.map((l) => `text|${l.text}`)

// The list, with the keyboard only.
keys(
  '@an, Enter, and typing on',
  PLAIN,
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' @an')
    await soon()
    is('list', await a.call('list'), ['Ann*', 'Änne Öst'])
    await a.key('Enter')
    is('closed', await a.call('list'), null)
    await a.type('x')
    is('cursor', (await a.call('where')).browserAgrees, true)
    is('mentioned', await a.call('mentioned'), ['id-Ann'])
  },
  [p1, p2, 'text|india juliet [@Ann] x'],
)
keys(
  'arrows down and round, and Tab',
  PLAIN,
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' @')
    await soon()
    is('list', await a.call('list'), ['Ann*', 'Bob Baker', 'Änne Öst'])
    await a.key('ArrowUp')
    is('round', await a.call('list'), ['Ann', 'Bob Baker', 'Änne Öst*'])
    await a.key('ArrowDown')
    await a.key('ArrowDown')
    await a.key('Tab')
  },
  [p1, p2, 'text|india juliet [@Bob Baker] '],
)
keys(
  'by the second name',
  PLAIN,
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' @ba')
    await soon()
    await a.key('Enter')
  },
  [p1, p2, 'text|india juliet [@Bob Baker] '],
)
keys(
  'Escape closes it, and Enter is Enter again',
  PLAIN,
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' @an')
    await soon()
    await a.key('Escape')
    is('list', await a.call('list'), null)
    await a.key('Enter')
    await a.type('x')
  },
  [p1, p2, 'text|india juliet @an', 'text|x'],
)
keys(
  'nobody of that name: Enter is Enter',
  PLAIN,
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' @zz')
    await soon()
    await a.key('Enter')
    await a.type('x')
  },
  [p1, p2, 'text|india juliet @zz', 'text|x'],
)
keys(
  'in front of a space: no second one',
  PLAIN,
  async (a) => {
    await a.call('caret', 'golf')
    await a.type(' @an')
    await soon()
    await a.key('Enter')
    await a.type('x')
  },
  [p1, 'text|echo foxtrot golf [@Ann] xhotel', p3],
)
keys(
  'at the start of a line, in an empty item, twice in a row',
  L('check', 'milk', ''),
  async (a) => {
    await a.call('caret', 'milk', false)
    await a.type('@an')
    await soon()
    await a.key('Enter')
    await a.call('caret', 'milk')
    await a.key('ArrowDown')
    for (const q of ['@an', '@bo']) {
      await a.type(q)
      await soon()
      await a.key('Enter')
    }
  },
  ['check|[@Ann] milk', 'check|[@Ann] [@Bob Baker] '],
)
keys(
  'in bold text the mention is bold',
  PLAIN,
  async (a) => {
    await a.call('select', 'juliet')
    await a.key('ControlOrMeta+b')
    await a.call('caret', 'juliet')
    await a.type(' @an')
    await soon()
    await a.key('Enter')
    await a.type('x')
  },
  [p1, p2, 'text|india <bold:juliet ><bold:[@Ann]><bold: x>'],
)
keys(
  'no list in an e-mail address or in code',
  [...PLAIN, ...L('code', 'kilo')],
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' me@an')
    await soon()
    is('address', await a.call('list'), null)
    await a.call('caret', 'kilo')
    await a.type(' @an')
    await soon()
    is('code', await a.call('list'), null)
  },
  [p1, p2, 'text|india juliet me@an', 'code|kilo @an'],
)
keys(
  'a click in the list',
  PLAIN,
  async (a) => {
    await a.call('caret', 'juliet')
    await a.type(' @')
    await soon()
    await a.page.locator('ul.mentions li').nth(1).click()
    await a.type('x')
  },
  [p1, p2, 'text|india juliet [@Bob Baker] x'],
)
const open = (name: string, f: Remote, arg: string[] | null, want: string[], still = true) =>
  keys(
    `the list is open, and somebody: ${name}`,
    PLAIN,
    async (a, room) => {
      await a.call('caret', 'golf')
      await a.type(' @an')
      await room.sync(a)
      await room.sync(room.b)
      await room.fromB(f, arg)
      await soon()
      is('open', (await a.call('list')) !== null, still)
      if (still) {
        await a.key('Enter')
        await a.type('x')
      }
    },
    want,
  )
open('types before it', ...type('echo', ' zulu'), [p1, 'text|echo zulu foxtrot golf [@Ann] xhotel', p3])
open(
  'presses Enter before it',
  () => {
    ed.caret('echo')
    ed.editor.commands.splitLine()
  },
  null,
  [p1, 'text|echo', 'text| foxtrot golf [@Ann] xhotel', p3],
)
open(
  'presses Enter behind it',
  () => {
    ed.caret('@an')
    ed.editor.commands.splitLine()
  },
  null,
  [p1, 'text|echo foxtrot golf [@Ann] x', 'text| hotel', p3],
)
open('types right behind it', ...type('@an', 'zulu'), [p1, 'text|echo foxtrot golf [@Ann] xzulu hotel', p3])
open(
  'adds a letter in it, so that it is nobody',
  ...type('@a', 'x'),
  [p1, 'text|echo foxtrot golf @axn hotel', p3],
  false,
)
open(
  'deletes it',
  () => {
    ed.select('@an')
    ed.editor.commands.deleteSelection()
  },
  null,
  [p1, 'text|echo foxtrot golf  hotel', p3],
  false,
)

// Keys beside a mention.
keys(
  'Backspace behind it, Delete before it: gone whole',
  M,
  async (a) => {
    await a.call('caret', '@Ann')
    await a.key('Backspace')
    await a.call('caret', '@Bob', false)
    await a.key('Delete')
  },
  ['text|alpha  bravo', 'text| charlie', three],
)
keys(
  'Backspace and Delete of the letters beside it leave it',
  M,
  async (a) => {
    await a.call('caret', 'alpha ')
    await a.key('Backspace')
    await a.call('caret', '@Ann')
    await a.key('Delete')
  },
  ['text|alpha[@Ann]bravo', two, three],
)
keys(
  'one arrow key goes over it, both ways',
  M,
  async (a) => {
    await a.call('caret', 'alpha ')
    await a.key('ArrowRight')
    await a.type('1')
    await a.key('ArrowLeft')
    await a.key('ArrowLeft')
    await a.type('2')
    is('cursor', (await a.call('where')).browserAgrees, true)
  },
  ['text|alpha 2[@Ann]1 bravo', two, three],
)
keys(
  'Shift and an arrow select it, and typing replaces it',
  M,
  async (a) => {
    await a.call('caret', 'alpha ')
    await a.key('Shift+ArrowRight')
    await a.type('x')
  },
  ['text|alpha x bravo', two, three],
)
keys(
  'typing before one that starts a line, behind one that ends it, and beside a lone one',
  [...M, ...L('text', '@Dan')],
  async (a) => {
    await a.call('caret', '@Bob', false)
    await a.type('x ')
    await a.call('caret', '@Cid')
    await a.type(' y')
    await a.call('caret', '@Dan', false)
    await a.type('1')
    await a.call('caret', '@Dan')
    await a.type('2')
  },
  [one, 'text|x [@Bob] charlie', 'text|delta [@Cid] y', 'text|1[@Dan]2'],
)
keys(
  'typing between two that touch',
  L('text', '@Ann@Bob'),
  async (a) => {
    await a.call('caret', '@Ann')
    await a.type('x')
  },
  ['text|[@Ann]x[@Bob]'],
)
keys(
  'Enter right before and right behind it',
  M,
  async (a) => {
    await a.call('caret', '@Ann', false)
    await a.key('Enter')
    await a.call('caret', '@Ann')
    await a.key('Enter')
  },
  ['text|alpha ', 'text|[@Ann]', 'text| bravo', two, three],
)
keys(
  'Backspace at the start of a line that begins with one, Delete at the end of one that ends with one',
  [...M, ...L('text', 'echo')],
  async (a) => {
    await a.call('caret', '@Bob', false)
    await a.key('Backspace')
    await a.call('caret', '@Cid')
    await a.key('Delete')
  },
  ['text|alpha [@Ann] bravo[@Bob] charlie', 'text|delta [@Cid]echo'],
)
keys(
  'Shift-Tab in code that begins with one leaves it',
  L('code', '@Ann  x'),
  async (a) => {
    await a.call('caret', 'x')
    await a.key('Shift+Tab')
  },
  ['code|[@Ann]  x'],
)
keys(
  'bold over one with keys, also on for somebody who types behind it',
  M,
  async (a, room) => {
    await a.call('select', 'alpha', 'bravo')
    await a.key('ControlOrMeta+b')
    await room.b.do(...type('@Ann', 'zulu'))
  },
  ['text|<bold:alpha ><bold:[@Ann]><bold:zulu bravo>', two, three],
)
keys(
  'a click on it, then typing, loses nothing',
  M,
  async (a) => {
    await a.page.locator('[data-type=mention]').first().click()
    await a.type('x')
  },
  null,
)

// WebKit copies what follows into the line above, and the editor reads it from the page again.
for (const [how, last] of [
  ['typing', 'x'],
  ['Backspace', ''],
])
  keys(
    `${how} over the end of the line before: a mention of somebody who has left stays one`,
    L('text', 'alpha', 'bravo @Zed charlie', 'delta'),
    async (a, room) => {
      const before = await a.do(() => ed.doc.store.clients.get(ed.doc.clientID)!.at(-1)!.id.clock)
      await a.call('select', 'pha', 'bra')
      if (last) await a.insert(last)
      else await a.key('Backspace')
      await room.b.do(...type('charlie', ' zulu'))
      is(
        'written',
        await a.do(
          (n) =>
            ed.doc.store.clients
              .get(ed.doc.clientID)!
              .map((s) =>
                s.id.clock > n && !s.deleted && 'content' in s && s.content instanceof ed.Y.ContentString
                  ? s.content.str
                  : '',
              )
              .join(''),
          before,
        ),
        last,
      )
    },
    [`text|al${last}vo [@Zed] charlie zulu`, 'text|delta'],
  )

keys(
  'the same with an object from a newer app',
  L('text', 'alpha', 'bravo charlie'),
  async (a, room) => {
    await room.b.do(() => {
      ed.doc.transact(() => {
        ed.binding.text.insertEmbed(11, { x: '"<b>' })
      }, 'newer')
    })
    await room.sync(room.b)
    await room.sync(a)
    await a.call('select', 'pha', 'bra')
    await a.insert('x')
    await room.settle()
    is(
      'in Yjs',
      await room.b.do(() =>
        ed.binding.text
          .toDelta()
          .map((x: { insert: unknown }) => x.insert)
          .filter((x: unknown) => typeof x !== 'string' && !(x as { l?: string }).l),
      ),
      [{ x: '"<b>' }],
    )
  },
  ['text|alxvo[[...]] charlie'],
)

// Undo.
keys(
  'undo of a choice gives the letters back, redo the mention',
  PLAIN,
  async (a, room) => {
    await a.call('caret', 'juliet')
    await a.type(' @an')
    await soon()
    await a.key('Enter')
    await room.fromB(...type('india', ' zulu'))
    await a.key(UNDO)
    await soon()
    is('undone', (await a.shape())[2], 'text|india zulu juliet @an')
    await a.key(REDO)
    await soon()
  },
  [p1, p2, 'text|india zulu juliet [@Ann] '],
)
keys(
  'undo of its deletion, somebody typed beside it',
  M,
  async (a, room) => {
    await a.call('caret', '@Ann')
    await a.key('Backspace')
    await room.fromB(...type('alpha', ' zulu'))
    await a.key(UNDO)
  },
  ['text|alpha zulu [@Ann] bravo', two, three],
)
keys(
  'both delete it unseen and both undo unseen: there once',
  M,
  async (a, room) => {
    for (const p of [a, room.b]) {
      await p.call('caret', '@Ann')
      await p.key('Backspace')
    }
    await room.settle()
    for (const p of [a, room.b]) await p.key(UNDO)
    await soon()
  },
  [one, two, three],
)
keys(
  'the cursor put behind an old @, an undone choice and a pasted @ open no list; typing on does',
  L('text', 'one ', 'two '),
  async (a, room) => {
    await room.b.do(() => {
      for (const [w, t] of [
        ['one ', '@'],
        ['two ', '@an'],
      ]) {
        ed.caret(w)
        ed.editor.commands.insertContent({ type: 'text', text: t })
      }
    })
    await room.sync(room.b)
    await room.sync(a)
    await a.call('caret', 'two @an')
    await soon()
    is('cursor', await a.call('list'), null)
    await a.call('caret', 'one @')
    await soon()
    is('cursor, other', await a.call('list'), null)
    await room.fromB(...type('two', ' zulu'))
    await soon()
    is('remote', await a.call('list'), null)
    await a.type('b')
    await soon()
    is('typed', await a.call('list'), ['Bob Baker*'])
    await a.call('caret', '@an')
    await soon()
    is('from an open one to another', await a.call('list'), null)
    await a.call('caret', 'one @b')
    await a.key('Enter')
    await a.type('x')
    await a.call('paste', { 'text/plain': ' @' })
    await soon()
    is('pasted', await a.call('list'), null)
  },
  null,
)

// Somebody else's edits beside it.
const beside = (name: string, at: [string, boolean], f: Remote, arg: string[] | null, want: string[]) =>
  keys(
    `the cursor is ${at[1] ? 'behind' : 'before'} it, and somebody ${name}`,
    M,
    async (a, room) => {
      await a.call('caret', ...at)
      await room.fromB(f, arg)
      is('cursor', (await a.call('where')).browserAgrees, true)
      await a.type('X')
    },
    want,
  )
const gone: [Remote, null] = [
  () => {
    ed.select('@Ann')
    ed.editor.commands.deleteSelection()
  },
  null,
]
beside('deletes it', ['@Ann', true], ...gone, ['text|alpha X bravo', two, three])
beside('deletes it', ['@Ann', false], ...gone, ['text|alpha X bravo', two, three])
beside('types at the same place', ['@Ann', true], ...type('@Ann', 'zulu'), ['text|alpha [@Ann]Xzulu bravo', two, three])
beside('types behind it', ['@Ann', false], ...type('@Ann', 'zulu'), ['text|alpha X[@Ann]zulu bravo', two, three])
beside(
  'presses Enter behind it',
  ['@Ann', true],
  () => {
    ed.caret('@Ann')
    ed.editor.commands.splitLine()
  },
  null,
  ['text|alpha [@Ann]X', 'text| bravo', two, three],
)
beside(
  'joins its line to the one before',
  ['@Bob', true],
  () => {
    ed.caret('@Bob', false)
    ed.editor.commands.joinLine()
  },
  null,
  ['text|alpha [@Ann] bravo[@Bob]X charlie', three],
)
keys('both choose somebody at the same place, unseen', PLAIN, async (a, room) => {
  for (const [p, q] of [
    [a, ' @ann'],
    [room.b, ' @bob'],
  ] as [Someone, string][]) {
    await p.call('caret', 'juliet')
    await p.type(q)
    await soon()
    await p.key('Enter')
  }
  await room.settle()
  const line = (await a.shape())[2]
  if (count(line, '[@Ann]') !== 1 || count(line, '[@Bob Baker]') !== 1) throw new Error(line)
})
keys('one deletes the line while the other mentions somebody in it: the mention stays', PLAIN, async (a, room) => {
  await a.do(() => {
    const { doc, tr } = ed.editor.state
    ed.editor.view.dispatch(tr.delete(doc.child(0).nodeSize, doc.child(0).nodeSize + doc.child(1).nodeSize))
  })
  await room.b.call('caret', 'golf')
  await room.b.type(' @an')
  await soon()
  await room.b.key('Enter')
  await room.settle()
  const all = (await a.shape()).join('\n')
  if (count(all, '[@Ann]') !== 1) throw new Error(all)
})

// Composing.
const ime: { only: 'chromium' } = { only: 'chromium' }
const places: Record<string, [string, boolean, string]> = {
  'right behind it': ['@Ann', true, 'text|alpha [@Ann]你好'],
  'right before it': ['@Ann', false, 'text|alpha 你好[@Ann]'],
}
for (const [where, [word, end, want]] of Object.entries(places)) {
  const others: [string, Remote, string[] | null, string][] = [
    ['types elsewhere', ...type('bravo', ' zulu'), `${want} bravo zulu`],
    [
      'types on its other side',
      ...type(end ? 'alpha ' : '@Ann', 'zulu'),
      end ? 'text|alpha zulu[@Ann]你好 bravo' : 'text|alpha 你好[@Ann]zulu bravo',
    ],
    ['deletes it', ...gone, 'text|alpha 你好 bravo'],
    [
      "presses Enter before its line's end",
      () => {
        ed.caret('bravo')
        ed.editor.commands.splitLine()
      },
      null,
      `${want} bravo`,
    ],
  ]
  for (const [what, f, arg, line] of others)
    keys(
      `composing ${where}, and somebody ${what}`,
      M,
      async (a, room) => {
        await a.call('caret', word, end)
        for (const t of ['n', 'ni', 'nihao']) {
          await a.compose(t)
          if (t === 'ni') await room.fromB(f, arg)
        }
        await a.composed('你好')
        await room.settle()
        is('line', (await room.b.shape())[0], line)
      },
      null,
      ime,
    )
}
const edges: [string, SeedLine[], [string, boolean], string[]][] = [
  ['at the start of a line, before one', M, ['@Bob', false], [one, 'text|你好[@Bob] charlie', three]],
  ['at the end of a line, behind one', M, ['@Cid', true], [one, two, 'text|delta [@Cid]你好']],
  ['between two that touch', L('text', '@Ann@Bob'), ['@Ann', true], ['text|[@Ann]你好[@Bob]']],
]
for (const [name, seed, at, want] of edges)
  keys(
    `composing ${name}`,
    seed,
    async (a) => {
      await a.call('caret', ...at)
      for (const t of ['n', 'nihao']) await a.compose(t)
      await a.composed('你好')
    },
    want,
    ime,
  )
keys(
  'a name that is composed: the list follows, Enter chooses',
  PLAIN,
  async (a, room) => {
    await a.do(() => {
      ed.people.push({ id: 'id-an', name: '安娜' })
    })
    await a.call('caret', 'juliet')
    await a.type(' @')
    for (const t of ['a', 'an']) await a.compose(t)
    await room.fromB(...type('india', ' zulu'))
    await a.composed('安')
    is('list', await a.call('list'), ['安娜*'])
    await a.key('Enter')
  },
  [p1, p2, 'text|india zulu juliet [@安娜] '],
  ime,
)

// Copy and paste. A, who pastes, may mention Ann, Bob Baker and Änne Öst.
keys(
  'copied in this editor and pasted: still mentions, with their bold',
  L('text', 'alpha @Ann bravo', '@Ann x', ''),
  async (a) => {
    await a.call('select', 'alpha', '@Ann')
    await a.key('ControlOrMeta+b')
    await a.do(() => {
      ed.editor.commands.setTextSelection({ from: 1, to: ed.find(' x') })
    })
    const data = await a.call('copy')
    is('as text', data['text/plain'].split(/\n+/), ['alpha @Ann bravo', '@Ann'])
    await a.do(() => {
      ed.editor.commands.setTextSelection(ed.editor.state.doc.content.size - 1)
    })
    await a.call('paste', data)
  },
  ['text|<bold:alpha ><bold:[@Ann]> bravo', 'text|[@Ann] x', 'text|<bold:alpha ><bold:[@Ann]> bravo', 'text|[@Ann]'],
)
keys(
  'one mention alone, copied into the middle of a word',
  L('text', 'alpha @Ann bravo'),
  async (a) => {
    await a.call('select', '@Ann')
    const data = await a.call('copy')
    await a.call('caret', 'bra')
    await a.call('paste', data)
    await a.type('x')
  },
  ['text|alpha [@Ann] bra[@Ann]xvo'],
)
keys(
  'one mention pasted over another',
  L('text', 'alpha @Ann bravo', '@Bob'),
  async (a) => {
    await a.do(() => {
      ed.people.push({ id: 'id-Bob', name: 'Bob' })
      ed.people.splice(1, 1)
    })
    await a.call('select', '@Bob')
    const data = await a.call('copy')
    await a.call('select', '@Ann')
    await a.call('paste', data)
  },
  ['text|alpha [@Bob] bravo', 'text|[@Bob]'],
)
keys(
  'a copy of somebody who may not be mentioned here becomes text',
  L('text', 'alpha @Eve bravo', ''),
  async (a) => {
    await a.call('select', 'alpha', 'bravo')
    const data = await a.call('copy')
    await a.do(() => {
      ed.editor.commands.setTextSelection(ed.editor.state.doc.content.size - 1)
    })
    await a.call('paste', data)
  },
  ['text|alpha [@Eve] bravo', 'text|alpha @Eve bravo'],
)
const foreign = (name: string, source: string, want: string[]) =>
  keys(
    `foreign: ${name}`,
    L('text', 'one', '', 'two'),
    async (a) => {
      await a.call('caret', 'one')
      await a.key('ArrowDown')
      await soon()
      await a.call('paste', { 'text/html': source, 'text/plain': 'plain' })
      is('mentioned', await a.call('mentioned'), want.join('').includes('[@Ann]') ? ['id-Ann'] : [])
      is('script', await a.do(() => globalThis.hacked ?? null), null)
    },
    ['text|one', ...want, 'text|two'],
  )
const span = (id: string, inner: string, label = 'Ann') =>
  `<span data-type="mention" data-id="${id}" data-label="${label}" data-mention-suggestion-char="@">${inner}</span>`
foreign('an unknown id is text', `<p>hi ${span('id-Eve', '@Ann')} there</p>`, ['text|hi @Ann there'])
foreign(
  'a known id gets its own name, not the one shown',
  `<p>hi ${span('id-Ann', '@The Boss', 'The Boss')} there</p>`,
  ['text|hi [@Ann] there'],
)
foreign(
  'in pieces: one mention, one text',
  `<p>${span('id-Ann', '<b>@</b><i>An</i>n')} ${span('id-Eve', '<b>@</b><i>Ev</i>e')}</p>`,
  ['text|[@Ann] <bold:@><italic:Ev>e'],
)
foreign(
  'marked as if copied from this editor',
  `<p data-line data-kind="text" data-pm-slice="1 1 []">hi ${span('id-Eve', '@Ann')} ${span('id-Ann', '@The Boss', 'The Boss')}<img src=x onerror="hacked=1"></p>`,
  ['text|hi @Ann [@Ann]'],
)
foreign(
  'no id, an empty one, another element, a script in the name',
  `<p><span data-type="mention">@Ann</span> ${span('', '@Bob')} <a data-type="mention" data-id="id-Ann">@Ann</a> ${span('id-Eve', '&lt;img src=x onerror=hacked=1&gt;<img src=x onerror="hacked=1">')}</p>`,
  ['text|@Ann @Bob @Ann <img src=x onerror=hacked=1>'],
)
foreign('in a list and in code', `<ul><li>${span('id-Ann', '@Ann')}</li></ul><pre>${span('id-Ann', '@Ann')} x</pre>`, [
  'bullet|[@Ann]',
  'code|@Ann x',
])
foreign(
  'hidden from the first reading of the HTML',
  `<i data-unknown></i><form><math><mtext></form><form><mglyph><style></math>${span('id-Eve', '@Eve')}</style></mglyph></form></mtext></math><p>hi</p>`,
  ['text|hi'],
)
foreign('an imitated object of a newer app', `<p>a <span data-unknown='{"m":"id-Eve"}'>b</span></p>`, ['text|a b'])
keys(
  'plain text that looks like one stays text; pasted into code too',
  [...L('text', 'one'), ...L('code', 'two')],
  async (a) => {
    await a.call('caret', 'one')
    await a.call('paste', { 'text/plain': ' @Ann.' })
    await a.call('caret', 'two')
    await a.call('paste', { 'text/html': span('id-Ann', '@Ann'), 'text/plain': ' @Ann' })
  },
  ['text|one @Ann.', 'code|two @Ann'],
)

// Objects this version does not know.
keys(
  'objects from a newer app are shown, stay, and do not end a line',
  PLAIN,
  async (a, room) => {
    await room.b.do(() => {
      const { text } = ed.binding
      ed.doc.transact(() => {
        text.insertEmbed(5, { x: 1, length: 9 })
        text.insertEmbed(12, new ed.Y.Map([['kind', 'chart']]))
      }, 'newer')
    })
    await room.sync(room.b)
    await room.sync(a)
    await a.call('caret', 'charlie')
    await a.type('!')
    await sleep(550)
    await a.call('select', 'alpha', 'bravo')
    await a.key('Backspace')
    await a.key(UNDO)
    await soon()
    await room.settle()
    is(
      'in Yjs',
      await room.b.do(() => {
        const d = ed.binding.text
          .toDelta()
          .map((x: { insert: unknown }) => x.insert)
          .filter((x: unknown) => typeof x !== 'string' && !(x as { l?: string }).l)
        return [d[0], d[1] instanceof ed.Y.Map]
      }),
      [{ x: 1, length: 9 }, true],
    )
  },
  ['text|alpha[[...]] bravo[[...]] charlie! delta', p2, p3],
)
