// @vitest-environment jsdom
import { everTyped, lostText } from '@graphbrain/description'
import { expect, it } from 'vitest'
import { Group } from '../../test/editor/group'
import { count, type SeedLine } from '../../test/editor/person'

// Undo by several people of deletions they made without seeing each other.

const PLAIN: SeedLine[] = [{ text: 'alpha bravo charlie delta echo foxtrot' }, { text: 'golf hotel india' }]
const WORDS = PLAIN.flatMap((line) => line.text.split(' '))

type Edit = (g: Group) => void
type Options = { lines?: SeedLine[]; names?: string[]; want?: (string | undefined)[]; shape?: string }
const is = (what: string, got: unknown, want: unknown) => expect(got, what).toEqual(want)

function undoing(
  name: string,
  { lines = PLAIN, names = ['A', 'B'], want, shape }: Options,
  run: (g: Group) => Promise<unknown>,
) {
  it(name, async () => {
    const g = await Group.open(lines, names)
    await run(g)
    expect(await g.problems()).toEqual([])
    if (want) expect(g.people[0]!.text()).toBe(want.join('\n'))
    if (shape) expect(g.people[0]!.shape()).toBe(shape)
    g.close()
  })
}

const all = PLAIN.map((l) => l.text)
const remove =
  (...ranges: [who: string, from: string, to?: string][]): Edit =>
  (g) => {
    for (const [who, from, to] of ranges) {
      g.at(who).newStep()
      g.at(who).remove(from, to)
    }
  }
/** Everybody deletes unseen, then undoes: before the deletions are synced, between, or one after the other. */
function everyWay(name: string, options: Options, edit: Edit, extra: (g: Group) => Promise<unknown> = async () => {}) {
  const names = options.names ?? ['A', 'B']
  const orders =
    names.length === 2
      ? [names, [...names].reverse()]
      : [names, [...names].reverse(), [names[1]!, names[2]!, names[0]!]]
  for (const order of orders) {
    const o = names.length > 2 || order !== names ? ` (${order.join(', ')})` : ''
    undoing(`${name}: both undo before anything syncs${o}`, options, async (g) => {
      edit(g)
      await g.undo(...order)
      await extra(g)
    })
    undoing(`${name}: deletions synced, undos unseen${o}`, options, async (g) => {
      edit(g)
      g.sync()
      await g.undo(...order)
      await extra(g)
    })
    undoing(`${name}: undos one after the other${o}`, options, async (g) => {
      edit(g)
      g.sync()
      for (const n of order) {
        await g.undo(n)
        g.sync()
      }
      await extra(g)
    })
    undoing(`${name}: one undoes offline, the other online${o}`, options, async (g) => {
      edit(g)
      await g.undo(order[0]!)
      g.sync(...order.slice(1))
      await g.undo(...order.slice(1))
      await extra(g)
    })
    undoing(`${name}: compacted between${o}`, options, async (g) => {
      edit(g)
      g.sync()
      g.compact()
      await g.undo(order[0]!)
      g.sync()
      g.compact()
      await g.undo(...order.slice(1))
      g.sync()
      g.compact()
      await extra(g)
    })
  }
}

everyWay('the same word', { want: all }, remove(['A', 'charlie'], ['B', 'charlie']))
everyWay('overlapping', { want: all }, remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']))
everyWay('one inside the other', { want: all }, remove(['A', 'bravo', 'echo'], ['B', 'charlie']))
everyWay('the same start', { want: all }, remove(['A', 'bravo', 'echo'], ['B', 'bravo', 'charlie']))
everyWay('across lines', { want: all }, remove(['A', 'echo', 'golf'], ['B', 'foxtrot', 'hotel']))
everyWay(
  'three people, overlapping',
  { names: ['A', 'B', 'C'], want: all },
  remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'hotel'], ['C', 'delta', 'echo']),
)
everyWay(
  'three people, nested',
  { names: ['A', 'B', 'C'], want: all },
  remove(['A', 'alpha', 'india'], ['B', 'bravo', 'golf'], ['C', 'delta']),
)
everyWay(
  'in two steps against one',
  { want: all },
  (g) => {
    remove(['A', 'bravo'], ['A', 'delta'], ['B', 'alpha', 'echo'])(g)
  },
  async (g) => {
    await g.undo('A')
  },
)
const KINDS: SeedLine[] = [
  { kind: 'heading', text: 'alpha bravo' },
  { kind: 'check', checked: true, indent: 1, text: 'charlie delta' },
  { kind: 'code', text: 'echo' },
  { kind: 'bullet', text: 'foxtrot' },
]
const SHAPE = 'h(alpha bravo) >[x](charlie delta) code(echo) li(foxtrot)'
everyWay(
  'lines of four kinds',
  { lines: KINDS, shape: SHAPE },
  remove(['A', 'bravo', 'echo'], ['B', 'delta', 'foxtrot']),
)
everyWay('a join of two kinds', { lines: KINDS, shape: SHAPE }, (g) => {
  for (const c of g.people) {
    c.newStep()
    c.join('charlie')
  }
})
everyWay('a line deleted whole', { lines: KINDS, shape: SHAPE }, (g) => {
  for (const c of g.people) {
    c.newStep()
    c.removeLine('charlie')
  }
})
const bold: Edit = (g) => {
  g.at('A').select('bravo', 'charlie').toggleBold()
  g.at('A').select('charlie', 'delta').toggleItalic()
  g.at('A').select('echo').setLink({ href: 'https://example.com' })
  g.sync()
}
everyWay(
  'bold, italic and a link',
  { shape: 'p(alpha <bold:bravo ><bold+italic:charlie><italic: delta> <link:echo> foxtrot) p(golf hotel india)' },
  (g) => {
    bold(g)
    remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo'])(g)
  },
)

// Mentions: a character like any other for all of this.
const NAMED: SeedLine[] = [{ text: 'alpha bravo @Ann charlie delta' }, { kind: 'check', text: '@Bob echo' }]
const NAMES = 'p(alpha bravo [@Ann] charlie delta) [ ]([@Bob] echo)'
const quiet = async (g: Group) => {
  g.sync()
  is('told', g.told, [])
}
everyWay('the same mention', { lines: NAMED, shape: NAMES }, remove(['A', '@Ann'], ['B', '@Ann']), quiet)
everyWay(
  'a mention, and a range with it',
  { lines: NAMED, shape: NAMES },
  remove(['A', '@Ann'], ['B', 'bravo', 'charlie']),
  quiet,
)
everyWay(
  'ranges that share only a mention',
  { lines: NAMED, shape: NAMES },
  remove(['A', 'bravo', '@Ann'], ['B', '@Ann', 'charlie']),
  quiet,
)
everyWay(
  'across lines, with two mentions',
  { lines: NAMED, shape: NAMES },
  remove(['A', '@Ann', '@Bob'], ['B', 'delta', 'echo']),
  quiet,
)
everyWay(
  'three people, one mention',
  { lines: NAMED, shape: NAMES, names: ['A', 'B', 'C'] },
  remove(['A', '@Ann'], ['B', 'bravo', '@Ann'], ['C', '@Ann', '@Bob']),
  quiet,
)
everyWay(
  'a join before a mention',
  { lines: NAMED, shape: NAMES },
  (g) => {
    for (const c of g.people) {
      c.newStep()
      c.join('@Bob')
    }
  },
  quiet,
)
everyWay(
  'a bold mention',
  { lines: NAMED, shape: NAMES.replace('bravo [@Ann]', '<bold:bravo ><bold:[@Ann]>') },
  (g) => {
    g.at('A').select('bravo', '@Ann').toggleBold()
    g.sync()
    remove(['A', '@Ann'], ['B', 'bravo', 'charlie'])(g)
  },
  quiet,
)
everyWay(
  'a mention, then redo and undo again by both',
  { lines: NAMED, shape: NAMES },
  remove(['A', '@Ann'], ['B', 'bravo', 'charlie']),
  async (g) => {
    for (let i = 0; i < 3; i++) {
      await g.redo('A', 'B')
      if (i % 2) g.sync()
      await g.undo('A', 'B')
      g.sync()
    }
    await quiet(g)
  },
)
everyWay(
  'a mention made by A, deleted by both',
  { lines: NAMED, shape: NAMES.replace('delta', 'delta [@Zoe]') },
  (g) => {
    g.at('A').mention('delta', 'Zoe')
    g.sync()
    g.at('A').binding.undoer.clear()
    remove(['A', '@Zoe'], ['B', 'delta', '@Zoe'])(g)
  },
  async (g) => {
    g.sync()
    is('told', g.told, ['id-Zoe'])
  },
)
undoing('a mention taken out before its row is sent: nobody is told', { lines: NAMED, shape: NAMES }, async (g) => {
  g.at('A').mention('delta', 'Zoe')
  g.at('A').remove(' @Zoe')
  await quiet(g)
})
undoing(
  'the same, and it comes back with undo in a later row: now that person is told',
  { lines: NAMED },
  async (g) => {
    g.at('A').newStep()
    g.at('A').mention('delta', 'Zoe')
    g.at('A').newStep()
    g.at('A').remove(' @Zoe')
    g.sync()
    is('told', g.told, [])
    await g.undo('A')
    g.sync()
    is('told', g.told, ['id-Zoe'])
  },
)
undoing('history: a deleted mention is found, and nothing counts as lost', { lines: NAMED }, async (g) => {
  remove(['A', '@Ann'])(g)
  g.sync()
  is('lost', lostText(g.server), [])
  g.compact()
  is('found', everTyped([g.history!]).join('\n').includes('@Ann'), true)
})

// Redo, and undo again.
// If B had brought the word back already, A's undo changed nothing, and there is nothing for A to redo.
everyWay('then one redoes', {}, remove(['A', 'charlie'], ['B', 'charlie']), async (g) => {
  g.sync()
  const did = g.at('A').binding.undoer.canRedo()
  await g.redo('A')
  g.sync()
  is('charlie', count(g.at('A').text(), 'charlie'), did ? 0 : 1)
  if (did) {
    await g.undo('A')
    g.sync()
    is('undone again', g.at('A').text(), all.join('\n'))
  }
})
everyWay(
  'then the other redoes',
  { want: ['alpha bravo  delta echo foxtrot', all[1]] },
  remove(['A', 'charlie'], ['B', 'charlie']),
  async (g) => {
    g.sync()
    await g.redo('B')
    // B's undo did nothing if A had brought the word back already. Then there is nothing to redo.
    if (g.at('B').text().includes('charlie')) {
      await g.redo('A')
    }
  },
)
everyWay(
  'then both redo and undo again, unseen, three times',
  { want: all },
  remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']),
  async (g) => {
    for (let i = 0; i < 3; i++) {
      await g.redo('A', 'B')
      if (i % 2) g.sync()
      await g.undo('A', 'B')
      if (i < 2) g.sync()
    }
  },
)
// Reload: a new session has no steps to undo, but must know which characters are copies.
everyWay(
  'then reloaded, deleted again by both, undone again',
  { want: all },
  remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']),
  async (g) => {
    g.sync()
    await g.reload('A')
    remove(['A', 'charlie'], ['B', 'bravo', 'charlie'])(g)
    await g.undo('A', 'B')
  },
)
everyWay(
  'then compacted, all reloaded, deleted again by both, undone again',
  { want: all },
  remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo']),
  async (g) => {
    g.sync()
    g.compact()
    await g.reload('A')
    await g.reload('B')
    remove(['A', 'charlie'], ['B', 'bravo', 'charlie'])(g)
    await g.undo('A', 'B')
  },
)

// Only one's own, and nothing of anybody else's.
undoing('only one of two undoes: the word is back once', { want: all }, async (g) => {
  remove(['A', 'charlie'], ['B', 'charlie'])(g)
  g.sync()
  await g.undo('A')
})
undoing(
  'what a third person typed in the restored word survives when the other undo arrives',
  { names: ['A', 'B', 'C'] },
  async (g) => {
    remove(['A', 'bravo', 'delta'], ['B', 'charlie'])(g)
    g.sync()
    await g.undo('B') // offline
    await g.undo('A')
    g.sync('A', 'C')
    g.at('C').typeAfter('char', 'ZULU')
    g.at('C').typeAfter('delta', ' YANKEE')
    g.sync('A', 'C')
    g.sync()
    const text = g.at('A').text()
    for (const w of ['ZULU', 'YANKEE', 'bravo', 'delta', 'char', 'lie']) is(w, count(text, w), 1)
  },
)
undoing('the same, with the copies of the other person kept', { names: ['A', 'B', 'C'] }, async (g) => {
  remove(['A', 'charlie'], ['B', 'bravo', 'delta'])(g)
  g.sync()
  await g.undo('B')
  await g.undo('A')
  g.sync('A', 'C')
  g.at('C').typeAfter('char', 'ZULU')
  g.sync('A', 'C')
  g.sync()
  for (const w of ['ZULU', 'bravo', 'delta', 'char', 'lie']) is(w, count(g.at('A').text(), w), 1)
})
for (const [from, to] of [
  ['charlie', 'charlie'],
  ['bravo', 'delta'],
] as const)
  undoing(
    `a third person ticks and indents a restored line, then the other undo (${from} to ${to}) arrives`,
    {
      names: ['A', 'B', 'C'],
      lines: ['alpha', 'bravo', 'charlie', 'delta'].map((text) => ({ kind: 'check', text })),
      shape: '[ ](alpha) [ ](bravo) >[x](charlie) [ ](delta)',
    },
    async (g) => {
      g.at('A').newStep()
      g.at('A').removeLine('charlie')
      if (from === to) g.at('B').removeLine('charlie')
      else remove(['B', from, to])(g)
      g.sync()
      await g.undo('B')
      await g.undo('A')
      g.sync('A', 'C')
      g.at('C').tick('charlie')
      g.at('C').indent('charlie')
      g.sync('A', 'C')
      g.sync()
    },
  )
undoing(
  'a third person deletes the restored word; the late undo does not bring it back twice',
  { names: ['A', 'B', 'C'] },
  async (g) => {
    remove(['A', 'charlie'], ['B', 'charlie'])(g)
    g.sync()
    await g.undo('B')
    await g.undo('A')
    g.sync('A', 'C')
    g.at('C').newStep()
    g.at('C').remove('charlie')
    g.sync()
    is('at most once', count(g.at('A').text(), 'charlie') <= 1, true)
    await g.undo('C')
    g.sync()
    is('after C undoes it', count(g.at('A').text(), 'charlie'), 1)
  },
)
undoing('A typed, B deleted it and undid that: A undoes the typing', { want: all }, async (g) => {
  g.at('A').newStep()
  g.at('A').typeAfter('bravo', ' zulu')
  g.sync()
  g.at('B').newStep()
  g.at('B').remove(' zulu')
  g.sync()
  await g.undo('B')
  g.sync()
  await g.undo('A')
})
undoing('undo leaves what somebody else typed in the deleted range', {}, async (g) => {
  g.at('B').typeAfter('charlie', ' zulu')
  remove(['A', 'bravo', 'delta'])(g)
  g.sync()
  await g.undo('A')
  g.sync()
  for (const w of [...WORDS, 'zulu']) is(w, count(g.at('B').text(), w), 1)
})
undoing(
  'one undoes a heading that both made, then the other',
  { shape: 'p(alpha bravo charlie delta echo foxtrot) p(golf hotel india)' },
  async (g) => {
    for (const c of g.people) {
      c.newStep()
      c.setAttrs('alpha', { kind: 'heading' })
    }
    g.sync()
    await g.undo('A')
    g.sync()
    await g.undo('B')
  },
)
undoing(
  'undo does not take back a change of kind that somebody made later',
  { shape: 'p(alpha bravo charlie delta echo foxtrot) li(golf hotel india)' },
  async (g) => {
    g.at('A').newStep()
    g.at('A').setAttrs('golf', { kind: 'heading' })
    g.sync()
    g.at('B').setAttrs('golf', { kind: 'bullet' })
    g.sync()
    await g.undo('A')
  },
)
undoing(
  'somebody empties the description while another has all of it selected: that one writes nothing, and undo brings the heading back',
  { lines: [{ kind: 'heading', text: 'alpha bravo' }], shape: 'h(alpha bravo)' },
  async (g) => {
    g.at('A').select('alpha', 'bravo')
    g.at('B').newStep()
    g.at('B').caretAfter('bravo')
    g.at('B').editor.view.dispatch(g.at('B').editor.state.tr.delete(1, 12))
    const wrote = g.at('A').rows.length
    g.sync()
    is('kind', [g.at('A').shape(), g.at('B').shape()], ['h()', 'h()'])
    is('rows A wrote', g.at('A').rows.length, wrote)
    await g.undo('B')
  },
)
undoing('history: nothing counts as lost, and all text is found', {}, async (g) => {
  remove(['A', 'bravo', 'delta'], ['B', 'charlie', 'echo'])(g)
  g.sync()
  await g.undo('A', 'B')
  g.sync()
  is('lost before compaction', lostText(g.server), [])
  g.compact()
  is('lost after', lostText([g.history!]), [])
  is(
    'all found',
    WORDS.filter((w) => !everTyped([g.history!]).join('\n').includes(w)),
    [],
  )
})
