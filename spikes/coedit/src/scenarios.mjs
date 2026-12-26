// Edits made at the same time by people who cannot see each other's, for every layout.
// Every word is unique, so `once` and `never` catch lost, doubled and undeleted text. `together` are
// words that must end up in one line, `beside` a text that must be there as it is, `ticked` and `attrs` what must be true of a line.
const lines = (kind, ...texts) => texts.map((text) => ({ kind, text }))
export const PLAIN = lines('text', 'alpha bravo charlie delta echo foxtrot', 'golf hotel india')
export const CODE = PLAIN.map((line) => ({ ...line, kind: 'code' }))
export const LIST = lines('bullet', 'one', 'two', 'three')
export const TASKS = lines('check', 'milk', 'eggs', 'bread')

const words = (text) => text.split(' ')
const plain = words('alpha bravo charlie delta echo foxtrot golf hotel india')
const except = (all, ...out) => all.filter((w) => !out.includes(w))
const list = ['one', 'two', 'three']
const tasks = ['milk', 'eggs', 'bread']
const NAMED = lines('text', 'alpha @Ann bravo', '@Bob charlie', 'delta @Cid')
const named = ['alpha', '@Ann', 'bravo', '@Bob', 'charlie', 'delta', '@Cid']
const typing = (word, text) => (c) => c.typeAfter(word, text)
const both = (edit) => ({ A: [edit], B: [edit] })

export const scenarios = [
  // --- Task 1's cases
  { name: 'overlapping deletions', seed: PLAIN,
    edits: { A: [(c) => c.remove('bravo', 'delta')], B: [(c) => c.remove('charlie', 'echo')] },
    once: except(plain, 'bravo', 'charlie', 'delta', 'echo'), never: words('bravo charlie delta echo') },
  { name: 'the same deletion twice', seed: PLAIN,
    edits: both((c) => c.remove('charlie')), once: except(plain, 'charlie'), never: ['charlie'] },
  { name: 'typing inside a range somebody else deletes', seed: PLAIN,
    edits: { A: [(c) => c.remove('bravo', 'delta')], B: [typing('charlie', ' zulu')] },
    once: [...except(plain, 'bravo', 'charlie', 'delta'), 'zulu'], never: words('bravo charlie delta'), together: ['alpha', 'zulu', 'echo'] },
  { name: 'overlapping deletions across two paragraphs', seed: PLAIN,
    edits: { A: [(c) => c.remove('echo', 'golf')], B: [(c) => c.remove('foxtrot', 'hotel')] },
    once: except(plain, 'echo', 'foxtrot', 'golf', 'hotel'), never: words('echo foxtrot golf hotel') },
  { name: 'bold across a word somebody else inserts', seed: PLAIN,
    edits: { A: [(c) => c.select('bravo', 'delta').toggleBold()], B: [typing('charlie', ' zulu')] },
    once: [...plain, 'zulu'], together: ['charlie', 'zulu'] },
  { name: 'overlapping bold and italic', seed: PLAIN,
    edits: { A: [(c) => c.select('bravo', 'delta').toggleBold()], B: [(c) => c.select('charlie', 'echo').toggleItalic()] }, once: plain },
  { name: 'bold and a link across a deletion', seed: PLAIN,
    edits: { A: [(c) => c.select('bravo', 'delta').toggleBold(), (c) => c.select('echo').setLink({ href: 'https://example.com' })],
      B: [(c) => c.remove('charlie', 'echo')] },
    once: except(plain, 'charlie', 'delta', 'echo'), never: words('charlie delta echo') },
  { name: 'both add an item after the same one', seed: LIST,
    edits: { A: [(c) => c.addItem('one', 'yankee')], B: [(c) => c.addItem('one', 'zulu')] }, once: [...list, 'yankee', 'zulu'] },
  { name: 'typing in an item somebody else indents', seed: LIST,
    edits: { A: [(c) => c.indent('two')], B: [typing('two', ' zulu')] }, once: [...list, 'zulu'], together: ['two', 'zulu'] },
  { name: 'both indent the same item', seed: LIST, edits: both((c) => c.indent('two')), once: list },
  { name: 'typing in a paragraph somebody else makes a list', seed: PLAIN,
    edits: { A: [(c) => c.toList('hotel')], B: [typing('hotel', ' zulu')] }, once: [...plain, 'zulu'], together: ['hotel', 'zulu'] },
  { name: 'both make the same paragraph a list', seed: PLAIN, edits: both((c) => c.toList('hotel')), once: plain },
  { name: 'typing in a list somebody else makes a checklist', seed: LIST,
    edits: { A: [(c) => c.toChecklist('two')], B: [typing('two', ' zulu')] }, once: [...list, 'zulu'], together: ['two', 'zulu'] },
  { name: 'both tick, different boxes', seed: TASKS,
    edits: { A: [(c) => c.tick('milk')], B: [(c) => c.tick('bread')] }, once: tasks, attrs: { milk: { checked: true }, eggs: { checked: false }, bread: { checked: true } } },
  { name: 'both tick the same box', seed: TASKS, edits: both((c) => c.tick('eggs')), once: tasks, attrs: { eggs: { checked: true } } },
  { name: 'typing in an item somebody else ticks', seed: TASKS,
    edits: { A: [(c) => c.tick('eggs')], B: [typing('eggs', ' zulu')] }, once: [...tasks, 'zulu'], together: ['eggs', 'zulu'], attrs: { eggs: { checked: true } } },
  { name: 'ticking an item somebody else deletes', seed: TASKS,
    edits: { A: [(c) => c.tick('eggs')], B: [(c) => c.removeBlock('eggs')] }, once: ['milk', 'bread'], never: ['eggs'] },
  { name: 'typing after the point where somebody else splits', seed: PLAIN,
    edits: { A: [(c) => c.enter('charlie')], B: [typing('echo', ' zulu')] }, once: [...plain, 'zulu'], together: ['echo', 'zulu'] },
  { name: 'both split the same paragraph', seed: PLAIN,
    edits: { A: [(c) => c.enter('bravo')], B: [(c) => c.enter('delta')] }, once: plain },
  { name: 'typing in a paragraph somebody else joins to the one before', seed: PLAIN,
    edits: { A: [(c) => c.join('golf')], B: [typing('hotel', ' zulu')] }, once: [...plain, 'zulu'], together: ['hotel', 'zulu'] },
  { name: 'typing in a paragraph somebody else makes a heading', seed: PLAIN,
    edits: { A: [(c) => c.toHeading('hotel')], B: [typing('hotel', ' zulu')] }, once: [...plain, 'zulu'], together: ['hotel', 'zulu'] },
  { name: 'both make the same paragraph a heading', seed: PLAIN, edits: both((c) => c.toHeading('hotel')), once: plain },
  { name: 'three: overlapping deletions, bold and typing', seed: PLAIN,
    edits: { A: [(c) => c.remove('bravo', 'charlie'), typing('hotel', ' xray')],
      B: [(c) => c.remove('charlie', 'delta'), (c) => c.select('golf', 'india').toggleBold()],
      C: [typing('charlie', ' zulu'), typing('golf', ' yankee')] },
    once: [...except(plain, 'bravo', 'charlie', 'delta'), 'xray', 'yankee', 'zulu'], never: words('bravo charlie delta') },
  { name: 'three: checklist, ticks, new items and typing', seed: TASKS,
    edits: { A: [(c) => c.tick('milk'), (c) => c.addItem('eggs', 'xray')], B: [(c) => c.tick('milk'), (c) => c.addItem('eggs', 'yankee')],
      C: [typing('eggs', ' zulu'), (c) => c.tick('bread')] },
    once: [...tasks, 'xray', 'yankee', 'zulu'], together: ['eggs', 'zulu'] },

  // --- new in Task 1b
  { name: 'new: typing before the point where somebody else splits', seed: PLAIN,
    edits: { A: [(c) => c.enter('charlie')], B: [typing('alpha', ' zulu')] }, once: [...plain, 'zulu'], together: ['alpha', 'zulu'] },
  { name: 'new: Enter at the end of a line somebody else types in', seed: PLAIN,
    edits: { A: [(c) => c.enter('foxtrot')], B: [typing('foxtrot', ' zulu')] }, once: [...plain, 'zulu'], together: ['foxtrot', 'zulu'] },
  { name: 'new: Enter at the start of a line somebody else types in', seed: PLAIN,
    edits: { A: [(c) => c.enterBefore('golf')], B: [typing('hotel', ' zulu')] }, once: [...plain, 'zulu'], together: ['hotel', 'zulu'] },
  { name: 'new: typing in the first line of a join', seed: PLAIN,
    edits: { A: [(c) => c.join('golf')], B: [typing('bravo', ' zulu')] }, once: [...plain, 'zulu'], together: ['bravo', 'zulu'] },
  { name: 'new: typing in a line somebody else moves up', seed: PLAIN,
    edits: { A: [(c) => c.moveUp('golf')], B: [typing('hotel', ' zulu')] }, once: [...plain, 'zulu'], together: ['hotel', 'zulu'] },
  { name: 'new: both move the same line up', seed: PLAIN, edits: both((c) => c.moveUp('golf')), once: plain },
  { name: 'new: both type in the same new document', seed: [{ text: '' }],
    edits: { A: [(c) => c.type(1, 'yankee')], B: [(c) => c.type(1, 'zulu')] }, once: ['yankee', 'zulu'] },

  { name: 'new: both type in the same empty line', seed: [...PLAIN, { text: '' }],
    edits: { A: [(c) => c.type(c.editor.state.doc.content.size - 1, 'yankee')], B: [(c) => c.type(c.editor.state.doc.content.size - 1, 'zulu')] }, once: [...plain, 'yankee', 'zulu'] },

  // --- new in Task 1c: Enter or a join next to what somebody does to the whole line
  { name: 'new: ticking a box while somebody adds an item after it', seed: TASKS,
    edits: { A: [(c) => c.tick('eggs')], B: [(c) => c.addItem('eggs', 'zulu')] }, once: [...tasks, 'zulu'],
    attrs: { eggs: { checked: true }, zulu: { checked: false } } },
  { name: 'new: heading while somebody presses Enter at its end and types', seed: PLAIN, flat: true,
    edits: { A: [(c) => c.toHeading('hotel')], B: [(c) => c.addItem('india', 'zulu')] }, once: [...plain, 'zulu'],
    attrs: { hotel: { kind: 'heading' }, zulu: { kind: 'text' } } },
  { name: 'new: typing in code where somebody splits the line', seed: CODE, flat: true,
    edits: { A: [(c) => c.enter('bravo')], B: [typing('charlie', ' zulu')] }, once: [...plain, 'zulu'], together: ['charlie', 'zulu'],
    attrs: { alpha: { kind: 'code' }, charlie: { kind: 'code' }, golf: { kind: 'code' } } },
  { name: 'new: making a line code while somebody types and makes bold in it', seed: PLAIN, flat: true,
    edits: { A: [(c) => c.setAttrs('hotel', () => ({ kind: 'code' }))], B: [typing('hotel', ' zulu'), (c) => c.select('golf').toggleBold()] },
    once: [...plain, 'zulu'], together: ['hotel', 'zulu'], attrs: { hotel: { kind: 'code' } } },

  // --- new in Task 1e: beside a mention, which only the one text knows (`mention`)
  ...[
    { name: 'typing right behind a mention somebody deletes', edits: { A: [(c) => c.remove('@Ann')], B: [typing('@Ann', 'zulu')] }, once: [...except(named, '@Ann'), 'zulu'], never: ['@Ann'], together: ['alpha', 'zulu', 'bravo'] },
    { name: 'typing right before a mention somebody deletes', edits: { A: [(c) => c.remove('@Bob')], B: [(c) => c.typeBefore('@Bob', 'zulu')] }, once: [...except(named, '@Bob'), 'zulu'], never: ['@Bob'], together: ['zulu', 'charlie'] },
    { name: 'typing on both sides of a mention', edits: { A: [(c) => c.typeBefore('@Ann', 'yankee')], B: [typing('@Ann', 'zulu')] }, once: [...named, 'yankee', 'zulu'], beside: 'yankee@Annzulu' },
    { name: 'both delete the same mention', edits: both((c) => c.remove('@Ann')), once: except(named, '@Ann'), never: ['@Ann'] },
    { name: 'overlapping deletions that share a mention', edits: { A: [(c) => c.remove('alpha', '@Ann')], B: [(c) => c.remove('@Ann', '@Bob')] }, once: ['charlie', 'delta', '@Cid'], never: ['alpha', '@Ann', 'bravo', '@Bob'] },
    { name: 'mentioning inside a range somebody deletes', edits: { A: [(c) => c.remove('alpha', 'bravo')], B: [(c) => c.mention('@Ann', 'Zoe')] }, once: ['@Zoe', '@Bob', 'charlie'], never: ['alpha', '@Ann', 'bravo'] },
    { name: 'both mention somebody at the same place', edits: { A: [(c) => c.mention('bravo', 'Yan')], B: [(c) => c.mention('bravo', 'Zoe')] }, once: [...named, '@Yan', '@Zoe'], together: ['bravo', '@Yan', '@Zoe'] },
    { name: 'splitting right before a mention, typing right behind it', edits: { A: [(c) => c.enterBefore('@Ann')], B: [typing('@Ann', 'zulu')] }, once: [...named, 'zulu'], beside: '@Annzulu bravo' },
    { name: 'splitting right behind a mention, typing right before it', edits: { A: [(c) => c.enter('@Ann')], B: [(c) => c.typeBefore('@Ann', 'zulu')] }, once: [...named, 'zulu'], beside: 'zulu@Ann', together: ['alpha', '@Ann'] },
    { name: 'one splits before a mention, one behind it', edits: { A: [(c) => c.enterBefore('@Ann')], B: [(c) => c.enter('@Ann')] }, once: named },
    { name: 'splitting beside a mention somebody deletes', edits: { A: [(c) => c.enter('@Ann')], B: [(c) => c.remove('@Ann')] }, once: except(named, '@Ann'), never: ['@Ann'] },
    { name: 'joining a line that begins with a mention, typing behind it', edits: { A: [(c) => c.join('@Bob')], B: [typing('@Bob', 'zulu')] }, once: [...named, 'zulu'], beside: '@Bobzulu', together: ['bravo', 'zulu', 'charlie'] },
    { name: 'joining a line that begins with a mention somebody deletes', edits: { A: [(c) => c.join('@Bob')], B: [(c) => c.remove('@Bob')] }, once: except(named, '@Bob'), never: ['@Bob'], together: ['bravo', 'charlie'] },
    { name: 'deleting a line whole while somebody mentions in it', edits: { A: [(c) => c.removeBlock('charlie')], B: [(c) => c.mention('charlie', 'Zoe')] }, once: ['alpha', '@Ann', '@Zoe', '@Cid'], never: ['charlie', '@Bob'] },
    { name: 'bold over a mention, italic over part of it, and typing behind it', edits: { A: [(c) => c.select('alpha', '@Ann').toggleBold()], B: [(c) => c.select('@Ann', 'bravo').toggleItalic()], C: [typing('@Ann', 'zulu')] }, once: [...named, 'zulu'], beside: '@Annzulu' },
    { name: 'making a line code while somebody mentions in it', edits: { A: [(c) => c.setAttrs('charlie', () => ({ kind: 'code' }))], B: [(c) => c.mention('charlie', 'Zoe')] }, once: [...named, '@Zoe'], together: ['charlie', '@Zoe'], attrs: { charlie: { kind: 'code' } } },
    { name: 'three: a mention deleted, bold, and split', edits: { A: [(c) => c.remove('@Ann')], B: [(c) => c.select('alpha', 'charlie').toggleBold()], C: [(c) => c.enterBefore('@Ann')] }, once: except(named, '@Ann'), never: ['@Ann'] },
  ].map((s) => ({ ...s, name: `mention: ${s.name}`, seed: NAMED, flat: true, mention: true })),

  // --- attributes of one line; the nested layout has no such attributes
  { name: 'attributes: indent, and make it a checklist item', flat: true, seed: LIST,
    edits: { A: [(c) => c.indent('two')], B: [(c) => c.setAttrs('two', () => ({ kind: 'check' }))] }, once: list, attrs: { two: { kind: 'check', indent: 1 } } },
  { name: 'attributes: tick, and indent', flat: true, seed: TASKS,
    edits: { A: [(c) => c.tick('eggs')], B: [(c) => c.indent('eggs')] }, once: tasks, attrs: { eggs: { checked: true, indent: 1 } } },
  { name: 'attributes: tick, and make it plain text', flat: true, seed: TASKS,
    edits: { A: [(c) => c.tick('eggs')], B: [(c) => c.setAttrs('eggs', () => ({ kind: 'text' }))] }, once: tasks, attrs: { eggs: { checked: true, kind: 'text' } } },
  { name: 'attributes: heading against list, same attribute', flat: true, seed: PLAIN,
    edits: { A: [(c) => c.toHeading('hotel')], B: [(c) => c.toList('hotel')] }, once: plain, oneOf: { hotel: { kind: ['heading', 'bullet'] } } },
  { name: 'attributes: indent once against twice, same attribute', flat: true, seed: LIST,
    edits: { A: [(c) => c.indent('two')], B: [(c) => { c.indent('two'); c.indent('two') }] }, once: list, oneOf: { two: { indent: [1, 2] } } },
]
