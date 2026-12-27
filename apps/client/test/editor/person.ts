import { decodeRow, encodeRow, keepFormatting, LINE, textOf, type LineAttributes } from '@graphbrain/description'
import { Editor, type JSONContent } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import * as Y from 'yjs'
import { LineBinding } from '../../src/editor/binding'
import { editorExtensions } from '../../src/editor/extensions'
import { placed } from '../../src/editor/placed'

// jsdom has no layout.
for (const proto of [Range.prototype, Element.prototype]) {
  proto.getClientRects = () => [] as unknown as DOMRectList
  proto.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }) as DOMRect
}
document.elementFromPoint = () => null

/** A word like @Ann in the text is a mention, with the id `id-Ann`. */
export type SeedLine = { text: string } & Partial<LineAttributes>
export const seedOf = (lines: SeedLine[]): JSONContent => ({
  type: 'doc',
  content: lines.map(({ text, ...attrs }) => ({
    type: 'line',
    attrs: { ...LINE, ...attrs },
    content: text
      .split(/(@\S+)/)
      .filter(Boolean)
      .map((part) =>
        part.startsWith('@')
          ? { type: 'mention', attrs: { id: `id-${part.slice(1)}`, label: part.slice(1) } }
          : { type: 'text', text: part },
      ),
  })),
})

export const tick = () => new Promise<void>((resolve) => setTimeout(resolve))

/** One person with a headless editor over a document of their own. `flush` turns their edits into a row. */
export class Person {
  /** What they wrote, in order. */
  rows: string[] = []
  /** What they saw at each row, as a snapshot, and the same in plain form to check it against. */
  views: { snapshot: Uint8Array; json: string }[] = []
  doc = new Y.Doc()
  binding: LineBinding
  editor: Editor
  #written: Uint8Array[] = []

  private constructor(
    readonly name: string,
    rows: string[],
    { id, maxWait }: { id?: number; maxWait?: number },
  ) {
    if (id) this.doc.clientID = id // so that a random run can be repeated
    const text = keepFormatting(textOf(this.doc))
    for (const row of rows) Y.applyUpdate(this.doc, decodeRow(row), 'row')
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'row') this.#written.push(update)
    })
    this.binding = new LineBinding(text, { maxWait })
    this.editor = new Editor({
      element: document.createElement('div'),
      extensions: editorExtensions({ binding: this.binding, people: () => [] }),
    })
  }
  static async open(name: string, { rows = [], ...options }: { rows?: string[]; id?: number; maxWait?: number } = {}) {
    const person = new Person(name, rows, options)
    await tick() // Tiptap creates the editor after a moment
    return person
  }

  flush() {
    if (!this.#written.length) return
    this.rows.push(encodeRow(Y.mergeUpdates(this.#written)))
    this.#written = []
    this.views.push({ snapshot: Y.encodeSnapshot(Y.snapshot(this.doc)), json: this.json() })
  }
  receive(row: string) {
    this.binding.receive(decodeRow(row), 'row')
  }
  close() {
    this.editor.destroy()
    this.doc.destroy()
  }

  // --- what a person does -------------------------------------------------
  get #tr() {
    return this.editor.state.tr
  }
  /** Position of `word` in the editor; the end of it with `end`. */
  at(word: string, { end = false } = {}): number {
    let found: number | undefined
    this.editor.state.doc.forEach((line, pos) => {
      if (found !== undefined) return
      const { text, from, to } = placed(line)
      const i = text.indexOf(word)
      if (i >= 0) found = pos + 1 + (end ? to[i + word.length - 1]! : from[i]!)
    })
    if (found === undefined) throw new Error(`${this.name} has no "${word}" in ${this.shape()}`)
    return found
  }
  has(word: string) {
    return this.text().includes(word)
  }
  type(where: number, text: string) {
    this.editor.view.dispatch(this.#tr.insertText(text, where))
  }
  typeBefore(word: string, text: string) {
    this.type(this.at(word), text)
  }
  typeAfter(word: string, text: string) {
    this.type(this.at(word, { end: true }), text)
  }
  /** Selects from the start of one word to the end of another. */
  select(from: string, to = from) {
    this.editor.commands.setTextSelection({ from: this.at(from), to: this.at(to, { end: true }) })
    return this.editor.commands
  }
  caretAfter(word: string) {
    this.editor.commands.setTextSelection(this.at(word, { end: true }))
    return this.editor.commands
  }
  caretBefore(word: string) {
    this.editor.commands.setTextSelection(this.at(word))
    return this.editor.commands
  }
  remove(from: string, to = from) {
    this.select(from, to).deleteSelection()
  }
  seed(lines: SeedLine[]) {
    this.editor.commands.setContent(seedOf(lines))
  }
  /** The line around `word`. */
  line(word: string) {
    const $pos = this.editor.state.doc.resolve(this.at(word))
    return { pos: $pos.before(1), node: $pos.node(1), index: $pos.index(0) }
  }
  attrs(word: string) {
    return this.line(word).node.attrs as LineAttributes
  }
  setAttrs(word: string, change: Partial<LineAttributes>) {
    const { pos, node } = this.line(word)
    this.editor.view.dispatch(this.#tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...change }))
  }
  enter(word: string) {
    this.caretAfter(word).splitLine()
  }
  enterBefore(word: string) {
    this.caretBefore(word).splitLine()
  }
  addItem(word: string, text: string) {
    this.enter(word)
    this.type(this.editor.state.selection.from, text)
  }
  join(word: string) {
    this.editor.view.dispatch(this.#tr.join(this.line(word).pos))
  }
  indent(word: string) {
    this.setAttrs(word, { indent: this.attrs(word).indent + 1 })
  }
  tick(word: string) {
    this.setAttrs(word, { checked: !this.attrs(word).checked })
  }
  /** The whole list around the word. */
  toChecklist(word: string) {
    const { doc } = this.editor.state
    const { index, node } = this.line(word)
    let [first, last] = [index, index]
    while (doc.maybeChild(first - 1)?.attrs.kind === node.attrs.kind) first--
    while (doc.maybeChild(last + 1)?.attrs.kind === node.attrs.kind) last++
    const tr = this.#tr
    doc.forEach((line, pos, i) => {
      if (i >= first && i <= last) tr.setNodeMarkup(pos, undefined, { ...line.attrs, kind: 'check' })
    })
    this.editor.view.dispatch(tr)
  }
  removeLine(word: string) {
    const { pos, node } = this.line(word)
    this.editor.view.dispatch(this.#tr.delete(pos, pos + node.nodeSize))
  }
  /** Behind a word, a space and a mention. */
  mention(word: string, name: string) {
    const { schema } = this.editor.state
    const mention = schema.nodes.mention!.create({ id: `id-${name}`, label: name })
    this.editor.view.dispatch(this.#tr.insert(this.at(word, { end: true }), [schema.text(' '), mention]))
  }
  /** Selects between two positions, each moved into a line. */
  pick(from: number, to = from) {
    const { doc, tr } = this.editor.state
    this.editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(from), doc.resolve(to))))
  }
  /** What comes now is a new step of undo. */
  newStep() {
    this.binding.undoer.stopCapturing()
  }
  async undo() {
    this.editor.commands.undo()
    await tick()
  }
  async redo() {
    this.editor.commands.redo()
    await tick()
  }

  // --- what is in the document --------------------------------------------
  json() {
    return JSON.stringify(this.editor.getJSON())
  }
  text() {
    return this.editor.state.doc.content.content.map((line) => placed(line).text).join('\n')
  }
  /** Short form: p(alpha <bold:bravo>) >[x](milk [@Ann]) */
  shape(): string {
    return (this.editor.getJSON().content ?? []).map(lineShape).join(' ')
  }
  /** Where the editor and Yjs disagree. */
  problems(): string[] {
    const { doc, ends } = this.binding.drawn()
    return [
      ...(doc.eq(this.editor.state.doc) ? [] : [`${this.name}: editor and Yjs differ`]),
      ...(ends.join() === this.binding.ends.join() ? [] : [`${this.name}: the list of lines is wrong`]),
    ]
  }
}

function lineShape({ attrs, content = [] }: JSONContent): string {
  const { kind, indent, checked } = attrs as LineAttributes
  const sign = { text: 'p', heading: 'h', bullet: 'li', number: 'no', check: checked ? '[x]' : '[ ]', code: 'code' }[
    kind
  ]
  const inside = content.map((node) => {
    const text = node.text ?? (node.type === 'mention' ? `[@${node.attrs!.label}]` : '[...]')
    const marks = (node.marks ?? []).map((mark) => mark.type).sort()
    return marks.length ? `<${marks.join('+')}:${text}>` : text
  })
  return `${'>'.repeat(indent)}${sign}(${inside.join('')})`
}

export const count = (text: string, word: string) => text.split(word).length - 1
