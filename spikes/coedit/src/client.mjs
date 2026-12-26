// A headless Tiptap editor over its own Y.Doc, and the batching that turns its edits into rows.
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true })
for (const key of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'MutationObserver',
  'DOMParser', 'KeyboardEvent', 'Event', 'InputEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'])
  Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true, writable: true })
// jsdom has no layout.
for (const proto of [window.Range.prototype, window.Element.prototype]) {
  proto.getClientRects = () => []
  proto.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 })
}
window.document.elementFromPoint = () => null

const { Editor, Extension, Node } = await import('@tiptap/core')
const { default: StarterKit } = await import('@tiptap/starter-kit')
const { default: Collaboration } = await import('@tiptap/extension-collaboration')
const { default: TaskList } = await import('@tiptap/extension-task-list')
const { default: TaskItem } = await import('@tiptap/extension-task-item')
const Y = await import('yjs')

const { simpleDiff } = await import('lib0/diff')

export const BATCH_MS = 500
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const encode = (bytes) => Buffer.from(bytes).toString('base64')
export const decode = (text) => new Uint8Array(Buffer.from(text, 'base64'))
export { Y }

export class Client {
  static layout = 'nested'
  rows = [] // base64, in the order they were written
  views = []
  #buffer = []
  #timer
  #onRow

  constructor(name, { onRow, trailingNode = true, rows = [], id } = {}) {
    this.name = name
    this.#onRow = onRow
    this.doc = new Y.Doc()
    if (id) this.doc.clientID = id // so that a random run can be repeated
    // Before the editor exists, as an app would load a description from its local database.
    for (const row of rows) this.receive(row)
    this.doc.on('update', (update, origin) => {
      if (origin === 'row') return
      this.#buffer.push(update)
      this.#timer ??= setTimeout(() => this.flush(), BATCH_MS)
    })
    this.editor = new Editor({ element: document.createElement('div'), extensions: this.extensions({ trailingNode }) })
  }

  extensions({ trailingNode }) {
    return [
      StarterKit.configure({ undoRedo: false, ...(trailingNode ? {} : { trailingNode: false }) }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Collaboration.configure({ document: this.doc }),
    ]
  }

  get waiting() { return this.#buffer.length }

  flush() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    if (!this.#buffer.length) return
    const row = encode(Y.mergeUpdates(this.#buffer))
    this.#buffer = []
    this.rows.push(row)
    // What this person sees now, as a Yjs snapshot, and the same in plain form to check it against.
    this.views.push({ snapshot: Y.encodeSnapshot(Y.snapshot(this.doc)), json: this.json() })
    this.#onRow?.(row)
  }

  receive(row) { Y.applyUpdate(this.doc, decode(row), 'row') }

  close() {
    clearTimeout(this.#timer)
    this.editor.destroy()
    this.doc.destroy()
  }

  // --- what a person does -------------------------------------------------
  /** Position of `word` in the editor; the end of it with `end`. */
  at(word, { end = false } = {}) {
    let found
    this.editor.state.doc.descendants((node, pos) => {
      if (found !== undefined || !node.isTextblock) return
      // Blocks here hold only text, so an offset in textContent is an offset in the block.
      const i = node.textContent.indexOf(word)
      if (i >= 0) found = pos + 1 + i + (end ? word.length : 0)
    })
    if (found === undefined) throw new Error(`${this.name} has no "${word}" in ${this.shape()}`)
    return found
  }
  type(where, text) { this.editor.view.dispatch(this.editor.state.tr.insertText(text, where)) }
  typeBefore(word, text) { this.type(this.at(word), text) }
  typeAfter(word, text) { this.type(this.at(word, { end: true }), text) }
  /** Selects from the start of one word to the end of another. */
  select(from, to = from) {
    this.editor.commands.setTextSelection({ from: this.at(from), to: this.at(to, { end: true }) })
    return this.editor.commands
  }
  caretAfter(word) {
    this.editor.commands.setTextSelection(this.at(word, { end: true }))
    return this.editor.commands
  }
  caretBefore(word) {
    this.editor.commands.setTextSelection(this.at(word))
    return this.editor.commands
  }
  remove(from, to = from) { this.select(from, to).deleteSelection() }
  /** A key as the editor's own shortcuts handle it. */
  press(key) { this.editor.commands.keyboardShortcut(key) }

  // Changes of structure. The other layouts replace the ones that differ.
  seed(lines) {
    this.editor.commands.setContent(html(lines))
  }
  /** The outermost position and node of the paragraph or item around `word`. */
  block(word) {
    const $pos = this.editor.state.doc.resolve(this.at(word))
    const depth = $pos.depth > 1 ? $pos.depth - 1 : $pos.depth
    return { pos: $pos.before(depth), node: $pos.node(depth) }
  }
  enter(word) { this.caretAfter(word); this.press('Enter') }
  enterBefore(word) { this.caretBefore(word); this.press('Enter') }
  addItem(word, text) { this.enter(word); this.type(this.editor.state.selection.from, text) }
  join(word) { this.caretBefore(word).joinBackward() }
  indent(word) { this.caretAfter(word); this.press('Tab') }
  toList(word) { this.caretAfter(word).toggleBulletList() }
  toChecklist(word) { this.caretAfter(word).toggleTaskList() }
  toHeading(word) { this.caretAfter(word).toggleHeading({ level: 2 }) }
  tick(word) { this.setAttrs(word, (a) => ({ checked: !a.checked })) }
  setAttrs(word, change) {
    const { pos, node } = this.block(word)
    this.editor.view.dispatch(this.editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...change(node.attrs) }))
  }
  attrs(word) { return this.block(word).node.attrs }
  removeBlock(word) {
    const { pos, node } = this.block(word)
    this.editor.view.dispatch(this.editor.state.tr.delete(pos, pos + node.nodeSize))
  }
  /** As dragging it above the block before it does. */
  moveUp(word) {
    const { pos, node } = this.block(word)
    const before = this.editor.state.doc.resolve(pos).nodeBefore
    this.editor.view.dispatch(this.editor.state.tr.delete(pos, pos + node.nodeSize).insert(pos - before.nodeSize, node))
  }

  // --- what is in the document --------------------------------------------
  json() { return JSON.stringify(this.editor.getJSON()) }
  text() { return this.editor.getText({ blockSeparator: '\n' }) }
  /** Short form: p(alpha <bold>bravo) */
  shape() { return shapeOf(this.editor.getJSON()) }
}

const html = (lines) => {
  const group = { bullet: '<ul>', check: '<ul data-type="taskList">' }
  let out = '', open
  for (const { kind = 'text', text } of lines) {
    if (kind !== open) out += (group[open] ? '</ul>' : '') + (group[kind] ?? '')
    open = kind
    out += kind === 'text' ? `<p>${text}</p>` : `<li${kind === 'check' ? ' data-type="taskItem" data-checked="false"' : ''}><p>${text}</p></li>`
  }
  return out + (group[open] ? '</ul>' : '')
}

// --- the flat layout: one node type, everything else is an attribute --------
// No attribute is ever null, because the binding rewrites those on every pass.
const LINE = { kind: 'text', indent: 0, checked: false }
const Line = Node.create({
  name: 'line',
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes: () => Object.fromEntries(Object.entries(LINE).map(([key, value]) => [key, { default: value }])),
  parseHTML: () => [{ tag: 'p' }],
  renderHTML: ({ HTMLAttributes }) => ['p', HTMLAttributes, 0],
})
const flatExtensions = [
  StarterKit.configure(Object.fromEntries(['undoRedo', 'document', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem',
    'listKeymap', 'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'trailingNode'].map((name) => [name, false]))),
  Node.create({ name: 'doc', topNode: true, content: 'line+' }),
  Line,
]

/** Lines as elements, through the binding that Tiptap ships. */
export class FlatClient extends Client {
  static layout = 'flat'
  extensions() { return [...flatExtensions, Collaboration.configure({ document: this.doc })] }

  seed(lines) {
    this.editor.commands.setContent({ type: 'doc', content: lines.map(({ text, ...attrs }) => ({
      type: 'line', attrs: { ...LINE, ...attrs }, ...(text ? { content: [{ type: 'text', text }] } : {}) })) })
  }
  block(word) {
    const $pos = this.editor.state.doc.resolve(this.at(word))
    return { pos: $pos.before(1), node: $pos.node(1) }
  }
  #enterAt(pos) {
    const { state } = this.editor
    const { attrs } = state.doc.resolve(pos).parent
    const next = { ...attrs, kind: attrs.kind === 'heading' ? 'text' : attrs.kind, checked: false }
    this.editor.view.dispatch(state.tr.split(pos, 1, [{ type: state.schema.nodes.line, attrs: next }]))
    this.editor.commands.setTextSelection(pos + 2)
  }
  enter(word) { this.#enterAt(this.at(word, { end: true })) }
  enterBefore(word) { this.#enterAt(this.at(word)) }
  /** Enter in two steps: an empty line first, then the text moves. */
  enterInSteps(word) {
    const at = this.at(word, { end: true })
    const { pos, node } = this.block(word)
    const end = pos + node.nodeSize
    const tail = node.cut(at - pos - 1)
    const { view } = this.editor
    view.dispatch(this.editor.state.tr.insert(end, node.type.create(node.attrs)))
    view.dispatch(this.editor.state.tr.insert(end + 1, tail.content))
    view.dispatch(this.editor.state.tr.delete(at, end - 1))
  }
  /** Enter written to Yjs directly, so that the text after the cursor stays in its element. */
  enterKeepingTail(word) {
    const { pos, node } = this.block(word)
    const index = this.editor.state.doc.resolve(pos).index(0)
    const offset = this.at(word, { end: true }) - pos - 1
    const lines = this.doc.getXmlFragment('default')
    this.doc.transact(() => {
      const [line, text] = [new Y.XmlElement('line'), new Y.XmlText(node.textContent.slice(0, offset))]
      for (const [key, value] of Object.entries(node.attrs)) line.setAttribute(key, value)
      line.insert(0, [text])
      lines.get(index).get(0).delete(0, offset)
      lines.insert(index, [line])
    }, 'command')
  }
  join(word) {
    const { pos } = this.block(word)
    this.editor.view.dispatch(this.editor.state.tr.join(pos))
  }
  indent(word) { this.setAttrs(word, (a) => ({ indent: a.indent + 1 })) }
  toList(word) { this.setAttrs(word, () => ({ kind: 'bullet' })) }
  toHeading(word) { this.setAttrs(word, () => ({ kind: 'heading' })) }
  /** The whole list around the word, in one transaction. */
  toChecklist(word) {
    const { doc, tr } = this.editor.state
    const { kind } = this.attrs(word)
    const here = doc.resolve(this.at(word)).index(0)
    let [first, last] = [here, here]
    while (doc.maybeChild(first - 1)?.attrs.kind === kind) first--
    while (doc.maybeChild(last + 1)?.attrs.kind === kind) last++
    doc.forEach((node, pos, i) => { if (i >= first && i <= last) tr.setNodeMarkup(pos, undefined, { ...node.attrs, kind: 'check' }) })
    this.editor.view.dispatch(tr)
  }
  text() { return this.editor.state.doc.content.content.map((line) => line.textContent).join('\n') }
  shape() {
    return this.editor.getJSON().content.map(({ attrs, content = [] }) => {
      const mark = { text: 'p', heading: 'h', bullet: 'li', number: 'no', check: attrs.checked ? '[x]' : '[ ]' }[attrs.kind]
      return `${'>'.repeat(attrs.indent)}${mark}(${content.map(shapeOf).join('')})`
    }).join(' ')
  }
}

// --- the same lines as one text ---------------------------------------------
// A line ends in a newline that carries the line's attributes, so Enter inserts one character and
// joining deletes one. No text is ever copied. A small binding of our own, enough for these cases.
const isLineKey = (key) => key in LINE
const pick = (attrs, newline) =>
  Object.fromEntries(Object.entries(attrs).filter(([key, value]) => isLineKey(key) === newline && value !== null).sort(([a], [b]) => (a < b ? -1 : 1)))
/** Every character with the attributes that mean something on it. */
function charsOfText(ytext) {
  return ytext.toDelta().flatMap(({ insert, attributes = {} }) => insert.split('').map((ch) => ({ ch, attrs: pick(attributes, ch === '\n') })))
}
function charsOfDoc(doc) {
  const out = []
  doc.forEach((line) => {
    line.forEach((node) => {
      const attrs = Object.fromEntries(node.marks.map((m) => [m.type.name, m.attrs]))
      for (const ch of node.text.split('')) out.push({ ch, attrs: pick(attrs, false) })
    })
    out.push({ ch: '\n', attrs: pick(line.attrs, true) })
  })
  return out
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export class TextClient extends FlatClient {
  static layout = 'text'
  extensions() {
    const client = this
    return [...flatExtensions, Extension.create({
      name: 'lineText',
      onCreate() { client.#draw(this.editor) },
      onTransaction({ transaction }) { if (transaction.docChanged && !transaction.getMeta('row')) client.#write(transaction.doc) },
    })]
  }
  constructor(...args) {
    super(...args)
    this.ytext.observe((_, tr) => { if (tr.origin !== 'editor') this.#draw(this.editor) })
  }
  get ytext() { return this.doc.getText('lines') }

  #write(pmDoc) {
    const [old, now] = [charsOfText(this.ytext), charsOfDoc(pmDoc)]
    const string = (chars) => chars.map((c) => c.ch).join('')
    const { index, remove, insert } = simpleDiff(string(old), string(now))
    this.doc.transact(() => {
      this.ytext.delete(index, remove)
      // In runs of the same attributes, so that a word stays in one piece.
      for (let i = 0, end; i < insert.length; i = end) {
        for (end = i + 1; end < insert.length && same(now[index + end].attrs, now[index + i].attrs); end++);
        this.ytext.insert(index + i, insert.slice(i, end), now[index + i].attrs)
      }
      old.splice(index, remove, ...now.slice(index, index + insert.length))
      now.forEach(({ attrs }, i) => {
        if (same(attrs, old[i].attrs)) return
        const gone = Object.keys(old[i].attrs).filter((key) => !(key in attrs)).map((key) => [key, null])
        const changed = Object.entries(attrs).filter(([key, value]) => !same(value, old[i].attrs[key]))
        this.ytext.format(i, 1, Object.fromEntries([...gone, ...changed]))
      })
    }, 'editor')
  }

  #draw(editor) {
    const { schema, doc } = editor.state
    const lines = []
    let run = []
    const end = (attrs) => {
      lines.push(schema.nodes.line.create({ ...LINE, ...attrs }, run))
      run = []
    }
    for (const { ch, attrs } of charsOfText(this.ytext)) {
      if (ch === '\n') end(attrs)
      else run.push(schema.text(ch, Object.entries(attrs).map(([name, a]) => schema.marks[name].create(a))))
    }
    if (run.length || !lines.length) end({})
    const next = schema.nodes.doc.create(null, lines.map((line) => schema.nodes.line.create(line.attrs, schema.nodes.line.create(null, line.content).content)))
    const from = doc.content.findDiffStart(next.content)
    if (from === null) return
    let { a, b } = doc.content.findDiffEnd(next.content)
    const overlap = from - Math.min(a, b)
    if (overlap > 0) { a += overlap; b += overlap }
    editor.view.dispatch(editor.state.tr.replace(from, a, next.slice(from, b)).setMeta('row', true))
  }
}

const SHORT = { paragraph: 'p', heading: 'h', bulletList: 'ul', orderedList: 'ol', listItem: 'li', taskList: 'tasks', codeBlock: 'code' }
export function shapeOf(node) {
  if (node.type === 'text') {
    const marks = (node.marks ?? []).map((m) => m.type).sort().join('+')
    return marks ? `<${marks}:${node.text}>` : node.text
  }
  const inner = (node.content ?? []).map(shapeOf)
  if (node.type === 'doc') return inner.join(' ')
  const name = node.type === 'taskItem' ? (node.attrs.checked ? '[x]' : '[ ]') : SHORT[node.type] ?? node.type
  return `${name}(${inner.join('')})`
}
