// Edits made at the same time by people who cannot see each other's.
// Every word is unique, so `once` and `never` catch lost, doubled and undeleted text.
export const PLAIN = '<p>alpha bravo charlie delta echo foxtrot</p><p>golf hotel india</p>'
export const LIST = '<ul><li><p>one</p></li><li><p>two</p></li><li><p>three</p></li></ul>'
export const TASKS =
  '<ul data-type="taskList">' +
  ['milk', 'eggs', 'bread'].map((w) => `<li data-type="taskItem" data-checked="false"><p>${w}</p></li>`).join('') +
  '</ul>'

const words = (text) => text.split(' ')
const plain = words('alpha bravo charlie delta echo foxtrot golf hotel india')
const except = (all, ...out) => all.filter((w) => !out.includes(w))
const list = ['one', 'two', 'three']
const tasks = ['milk', 'eggs', 'bread']
const check = (word) => (c) => {
  // As a click on the box does: change the attribute of the item around the word.
  const $pos = c.editor.state.doc.resolve(c.at(word))
  const pos = $pos.before($pos.depth - 1)
  const { attrs } = c.editor.state.doc.nodeAt(pos)
  c.editor.view.dispatch(c.editor.state.tr.setNodeMarkup(pos, undefined, { ...attrs, checked: !attrs.checked }))
}
const typing = (word, text) => (c) => c.typeAfter(word, text)

export const scenarios = [
  // --- deletions
  { group: 'deletions', name: 'overlapping deletions', seed: PLAIN,
    edits: { A: [(c) => c.remove('bravo', 'delta')], B: [(c) => c.remove('charlie', 'echo')] },
    once: except(plain, 'bravo', 'charlie', 'delta', 'echo'), never: words('bravo charlie delta echo') },
  { group: 'deletions', name: 'the same deletion twice', seed: PLAIN,
    edits: { A: [(c) => c.remove('charlie')], B: [(c) => c.remove('charlie')] },
    once: except(plain, 'charlie'), never: ['charlie'] },
  { group: 'deletions', name: 'typing inside a range somebody else deletes', seed: PLAIN,
    edits: { A: [(c) => c.remove('bravo', 'delta')], B: [typing('charlie', ' zulu')] },
    once: [...except(plain, 'bravo', 'charlie', 'delta'), 'zulu'], never: words('bravo charlie delta') },
  { group: 'deletions', name: 'deletions across two paragraphs, overlapping', seed: PLAIN,
    edits: { A: [(c) => c.remove('echo', 'golf')], B: [(c) => c.remove('foxtrot', 'hotel')] },
    once: except(plain, 'echo', 'foxtrot', 'golf', 'hotel'), never: words('echo foxtrot golf hotel') },
  // --- formatting
  { group: 'formatting', name: 'bold across a word somebody else inserts', seed: PLAIN,
    edits: { A: [(c) => c.select('bravo', 'delta').toggleBold()], B: [typing('charlie', ' zulu')] },
    once: [...plain, 'zulu'] },
  { group: 'formatting', name: 'overlapping bold and italic', seed: PLAIN,
    edits: { A: [(c) => c.select('bravo', 'delta').toggleBold()], B: [(c) => c.select('charlie', 'echo').toggleItalic()] },
    once: plain },
  { group: 'formatting', name: 'bold and a link across a deletion', seed: PLAIN,
    edits: { A: [(c) => c.select('bravo', 'delta').toggleBold(), (c) => c.select('echo').setLink({ href: 'https://example.com' })],
      B: [(c) => c.remove('charlie', 'echo')] },
    once: except(plain, 'charlie', 'delta', 'echo'), never: words('charlie delta echo') },
  // --- lists
  { group: 'lists', name: 'both add an item after the same one', seed: LIST,
    edits: { A: [(c) => { c.caretAfter('one'); c.press('Enter'); c.type(c.editor.state.selection.from, 'yankee') }],
      B: [(c) => { c.caretAfter('one'); c.press('Enter'); c.type(c.editor.state.selection.from, 'zulu') }] },
    once: [...list, 'yankee', 'zulu'] },
  { group: 'lists', name: 'typing in an item somebody else indents', seed: LIST,
    edits: { A: [(c) => { c.caretAfter('two'); c.press('Tab') }], B: [typing('two', ' zulu')] },
    once: [...list, 'zulu'] },
  { group: 'lists', name: 'both indent the same item', seed: LIST,
    edits: { A: [(c) => { c.caretAfter('two'); c.press('Tab') }], B: [(c) => { c.caretAfter('two'); c.press('Tab') }] },
    once: list },
  { group: 'lists', name: 'typing in a paragraph somebody else makes a list', seed: PLAIN,
    edits: { A: [(c) => c.caretAfter('hotel').toggleBulletList()], B: [typing('hotel', ' zulu')] },
    once: [...plain, 'zulu'] },
  { group: 'lists', name: 'both make the same paragraph a list', seed: PLAIN,
    edits: { A: [(c) => c.caretAfter('hotel').toggleBulletList()], B: [(c) => c.caretAfter('hotel').toggleBulletList()] },
    once: plain },
  { group: 'lists', name: 'typing in a list somebody else makes a checklist', seed: LIST,
    edits: { A: [(c) => c.caretAfter('two').toggleTaskList()], B: [typing('two', ' zulu')] },
    once: [...list, 'zulu'] },
  // --- checkboxes
  { group: 'checkboxes', name: 'both tick, different boxes', seed: TASKS,
    edits: { A: [check('milk')], B: [check('bread')] }, once: tasks,
    shape: 'tasks([x](p(milk))[ ](p(eggs))[x](p(bread))) p()' },
  { group: 'checkboxes', name: 'both tick the same box', seed: TASKS,
    edits: { A: [check('eggs')], B: [check('eggs')] }, once: tasks,
    shape: 'tasks([ ](p(milk))[x](p(eggs))[ ](p(bread))) p()' },
  { group: 'checkboxes', name: 'typing in an item somebody else ticks', seed: TASKS,
    edits: { A: [check('eggs')], B: [typing('eggs', ' zulu')] }, once: [...tasks, 'zulu'],
    shape: 'tasks([ ](p(milk))[x](p(eggs zulu))[ ](p(bread))) p()' },
  { group: 'checkboxes', name: 'ticking an item somebody else deletes', seed: TASKS,
    edits: { A: [check('eggs')], B: [(c) => { const p = c.at('eggs'); const $p = c.editor.state.doc.resolve(p)
      c.editor.view.dispatch(c.editor.state.tr.delete($p.before($p.depth - 1), $p.after($p.depth - 1))) }] },
    once: ['milk', 'bread'], never: ['eggs'] },
  // --- blocks
  { group: 'blocks', name: 'typing after the point where somebody else splits the paragraph', seed: PLAIN,
    edits: { A: [(c) => { c.caretAfter('charlie'); c.press('Enter') }], B: [typing('echo', ' zulu')] },
    once: [...plain, 'zulu'] },
  { group: 'blocks', name: 'both split the same paragraph', seed: PLAIN,
    edits: { A: [(c) => { c.caretAfter('bravo'); c.press('Enter') }], B: [(c) => { c.caretAfter('delta'); c.press('Enter') }] },
    once: plain },
  { group: 'blocks', name: 'typing in a paragraph somebody else joins to the one before', seed: PLAIN,
    edits: { A: [(c) => c.caretBefore('golf').joinBackward()], B: [typing('hotel', ' zulu')] },
    once: [...plain, 'zulu'] },
  { group: 'blocks', name: 'typing in a paragraph somebody else makes a heading', seed: PLAIN,
    edits: { A: [(c) => c.caretAfter('hotel').toggleHeading({ level: 2 })], B: [typing('hotel', ' zulu')] },
    once: [...plain, 'zulu'] },
  { group: 'blocks', name: 'both make the same paragraph a heading', seed: PLAIN,
    edits: { A: [(c) => c.caretAfter('hotel').toggleHeading({ level: 2 })], B: [(c) => c.caretAfter('hotel').toggleHeading({ level: 2 })] },
    once: plain },
  // --- three people
  { group: 'three', name: 'three: overlapping deletions, bold and typing', seed: PLAIN,
    edits: { A: [(c) => c.remove('bravo', 'charlie'), typing('hotel', ' xray')],
      B: [(c) => c.remove('charlie', 'delta'), (c) => c.select('golf', 'india').toggleBold()],
      C: [typing('charlie', ' zulu'), typing('golf', ' yankee')] },
    once: [...except(plain, 'bravo', 'charlie', 'delta'), 'xray', 'yankee', 'zulu'], never: words('bravo charlie delta') },
  { group: 'three', name: 'three: checklist, ticks, new items and typing', seed: TASKS,
    edits: { A: [check('milk'), (c) => { c.caretAfter('eggs'); c.press('Enter'); c.type(c.editor.state.selection.from, 'xray') }],
      B: [check('milk'), (c) => { c.caretAfter('eggs'); c.press('Enter'); c.type(c.editor.state.selection.from, 'yankee') }],
      C: [typing('eggs', ' zulu'), check('bread')] },
    once: [...tasks, 'xray', 'yankee', 'zulu'] },
]
