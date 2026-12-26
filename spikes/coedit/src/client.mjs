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

const { Editor } = await import('@tiptap/core')
const { default: StarterKit } = await import('@tiptap/starter-kit')
const { default: Collaboration } = await import('@tiptap/extension-collaboration')
const { default: TaskList } = await import('@tiptap/extension-task-list')
const { default: TaskItem } = await import('@tiptap/extension-task-item')
const Y = await import('yjs')

export const BATCH_MS = 500
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const encode = (bytes) => Buffer.from(bytes).toString('base64')
export const decode = (text) => new Uint8Array(Buffer.from(text, 'base64'))
export { Y }

export class Client {
  rows = [] // base64, in the order they were written
  #buffer = []
  #timer
  #onRow

  constructor(name, { onRow, trailingNode = true, rows = [] } = {}) {
    this.name = name
    this.#onRow = onRow
    this.doc = new Y.Doc()
    // Before the editor exists, as an app would load a description from its local database.
    for (const row of rows) this.receive(row)
    this.doc.on('update', (update, origin) => {
      if (origin === 'row') return
      this.#buffer.push(update)
      this.#timer ??= setTimeout(() => this.flush(), BATCH_MS)
    })
    this.editor = new Editor({
      element: document.createElement('div'),
      extensions: [
        StarterKit.configure({ undoRedo: false, ...(trailingNode ? {} : { trailingNode: false }) }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Collaboration.configure({ document: this.doc }),
      ],
    })
  }

  get waiting() { return this.#buffer.length }

  flush() {
    clearTimeout(this.#timer)
    this.#timer = undefined
    if (!this.#buffer.length) return
    const row = encode(Y.mergeUpdates(this.#buffer))
    this.#buffer = []
    this.rows.push(row)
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

  // --- what is in the document --------------------------------------------
  json() { return JSON.stringify(this.editor.getJSON()) }
  text() { return this.editor.getText({ blockSeparator: '\n' }) }
  /** Short form: p(alpha <bold>bravo) */
  shape() { return shapeOf(this.editor.getJSON()) }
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
