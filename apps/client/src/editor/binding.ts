import {
  changeOf,
  Copies,
  isLineEnd,
  isMention,
  kindsOf,
  LINE,
  lineAttributes,
  mentionText,
  type LineAttributes,
  type UndoStep,
} from '@graphbrain/description'
import type { Editor } from '@tiptap/core'
import { Fragment, Slice, type Mark, type Node, type Schema } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { ReplaceStep, type Step } from '@tiptap/pm/transform'
import * as Y from 'yjs'

// The binding between the editor, whose document is a list of lines, and the Y.Text that it is kept in.
// @graphbrain/description says how the text is made up. A mention, and any object of a newer app, is one
// character in Yjs and one position in the editor.
//
// Local edits are written step by step, remote ones applied from what Yjs says changed. Neither side
// compares or redraws the whole document, so an edit touches only what it changed.

/** The marks a transaction can carry. */
export const META = {
  /** It shows somebody else's edit, or corrects the page. Nothing is written because of it. */
  row: 'row',
  /** It is a step of undo of its own. */
  ownStep: 'ownStep',
} as const

/** ProseMirror reads the composed text from the page shortly after the composition ends. */
const SETTLE_MS = 60
/** Some Android keyboards compose all the time. Without a limit, nobody else's edits would ever arrive. */
const MAX_WAIT_MS = 30_000
/** After that any moment between two compositions will do. ProseMirror reads the text within 20 ms. */
const SETTLE_LATE_MS = 25
const CHECK_MS = 100

type Attributes = Record<string, unknown>
type Change = { retain?: number; delete?: number; insert?: unknown; attributes?: Attributes }
/** A character of a line, or its end, with what it carries. `ch` of an object is only there to compare it by. */
type Char = { ch: string; attrs: Attributes; object?: unknown; broken?: boolean }
type KindChange = { key: string; from: unknown; to: unknown }
type Where = { anchor: Y.RelativePosition; head: Y.RelativePosition }

// --- what a line holds -----------------------------------------------------------
const marksOf = (schema: Schema, attrs: Attributes = {}): Mark[] =>
  Object.entries(attrs).flatMap(([name, value]) => {
    const type = schema.marks[name]
    return type && value !== null ? [type.create(value as Attributes)] : []
  })
/** What is inside a line: a piece of text, or an object. */
function nodeOf(schema: Schema, insert: unknown, attrs?: Attributes): Node {
  const marks = marksOf(schema, attrs)
  if (typeof insert === 'string') return schema.text(insert, marks)
  if (isMention(insert)) {
    return schema.nodes.mention!.create({ id: insert.m, label: mentionText(insert).slice(1) }, null, marks)
  }
  const data = insert instanceof Y.AbstractType ? insert.toJSON() : insert
  return schema.nodes.unknown!.create({ data }, null, marks)
}
const objectOf = ({ type, attrs }: Node): object =>
  type.name === 'mention' ? { m: attrs.id, n: attrs.label } : attrs.data
const sorted = (attrs: Attributes): Attributes =>
  Object.fromEntries(Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : 1)))
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const isLow = (ch?: string) => ch !== undefined && ch >= '\udc00' && ch <= '\udfff'

/** Every character of some lines. Characters of one run share their attributes. */
function charsOf(doc: Node, first: number, last: number): Char[] {
  const out: Char[] = []
  for (let i = first; i <= last; i++) {
    const line = doc.child(i)
    line.forEach((node) => {
      const attrs = sorted(Object.fromEntries(node.marks.map((mark) => [mark.type.name, mark.attrs])))
      if (!node.isText) {
        const object = objectOf(node)
        out.push({ ch: `\0${JSON.stringify(object)}`, object, attrs })
        return
      }
      // A newline inside a line cannot be: it would be a line. `#writeStep` has the editor redrawn.
      for (const ch of node.text!.split('')) out.push(ch === '\n' ? { ch: ' ', attrs, broken: true } : { ch, attrs })
    })
    const changed = Object.entries(LINE).filter(([key, value]) => line.attrs[key] !== value)
    out.push({ ch: '\n', attrs: sorted(Object.fromEntries(changed.map(([key]) => [key, line.attrs[key]]))) })
  }
  return out
}
const isEnd = ({ ch }: Char) => ch === '\n'

function setLine(tr: Transaction, pos: number, attrs: Attributes) {
  const line = tr.doc.nodeAt(pos)!
  for (const [key, value] of Object.entries(attrs)) if (line.attrs[key] !== value) tr.setNodeAttribute(pos, key, value)
}

// --- positions ----------------------------------------------------------------
// A line takes its length + 2 in the editor and its length + 1 in Yjs.
const indexOf = (doc: Node, pos: number) => {
  const $pos = doc.resolve(pos)
  return pos - $pos.index(0) - $pos.depth
}
/** The line an index is in. An index is at most the length of the text without its last line's end. */
function lineAt(doc: Node, index: number) {
  let [start, linePos] = [0, 0]
  for (let i = 0; i < doc.childCount; i++) {
    const line = doc.child(i)
    if (index <= start + line.content.size) return { i, line, linePos, pos: linePos + 1 + index - start, start }
    start += line.content.size + 1
    linePos += line.nodeSize
  }
  throw new RangeError(`index ${index} is not in the document`)
}

// --- what Yjs says ---------------------------------------------------------------
/**
 * What changed in the text, as Yjs's own `event.delta` gives it, but only read. That one also deletes
 * marks that look unneeded, in this document alone, and then people see different words bold. Formatting
 * that changed on text that stays is not in here: #marks does that.
 */
function deltaOf(event: Y.YTextEvent): Change[] {
  const delta: Change[] = []
  const marks: Attributes = {}
  const insert = (value: unknown) => {
    const last = delta.at(-1)
    const attributes = Object.keys(marks).length ? { ...marks } : undefined
    if (typeof value === 'string' && typeof last?.insert === 'string' && same(attributes, last.attributes))
      last.insert += value
    else delta.push({ insert: value, attributes })
  }
  const pass = (kind: 'retain' | 'delete', length: number) => {
    const last = delta.at(-1)
    if (last?.[kind] !== undefined) last[kind] += length
    else delta.push({ [kind]: length })
  }
  for (let item = (event.target as Y.Text)._start; item; item = item.right) {
    const { content } = item
    if (content instanceof Y.ContentFormat) {
      const { key, value } = content as unknown as { key: string; value: unknown }
      if (item.deleted) continue
      if (value === null) delete marks[key]
      else marks[key] = value
    } else if (!item.countable) continue
    else if (event.adds(item)) {
      if (!item.deleted) insert(content instanceof Y.ContentString ? content.str : content.getContent()[0])
    } else if (event.deletes(item)) pass('delete', item.length)
    else if (!item.deleted) pass('retain', item.length)
  }
  if (delta.at(-1)?.retain) delta.pop()
  return delta
}
function touchesFormatting(tr: Y.Transaction): boolean {
  const { store } = tr.doc
  let found = false
  const look = (struct: Y.Item | Y.GC) => {
    if (struct instanceof Y.Item && struct.content instanceof Y.ContentFormat) found = true
  }
  Y.iterateDeletedStructs(tr, tr.deleteSet, look)
  for (const [client, structs] of store.clients) {
    const since = tr.beforeState.get(client) ?? 0
    for (let i = structs.length - 1; !found && i >= 0 && structs[i]!.id.clock >= since; i--) look(structs[i]!)
  }
  return found
}

/**
 * Give it everything that arrives with `receive`, and send no row while `waiting`: nobody else needs to see
 * "nihao" become 你好, or could delete it and bring it back with undo. It takes a text on which
 * `keepFormatting` was called before the first row was loaded.
 */
export class LineBinding {
  readonly text: Y.Text
  readonly kinds: Y.Map<unknown>
  readonly undoer: Y.UndoManager
  /** The id of every line. */
  ends: string[] = []

  #doc: Y.Doc
  #copies: Copies
  #editor: Editor | null = null
  /** Yjs has text behind the last line's end, or nothing at all. The editor shows a line there. */
  #open = false
  /** Where the person was before the transaction that is being written. */
  #before: Where | undefined
  #composedBefore = false
  #changed: KindChange[] = []
  #broken = false

  #maxWait: number
  /** Rows that arrived while the person was composing. */
  #held: [update: Uint8Array, origin: unknown][] = []
  #settling: ReturnType<typeof setTimeout> | undefined
  #heldSince = 0
  /**
   * Whether the browser composes, from its own events. ProseMirror's `composing` is not enough: for a click on
   * Bold it ends the composition for itself only, and a row that came in then would double the text.
   */
  #composing = false
  /** Where the browser composes, and what is there. */
  #composed: { node: globalThis.Node; text: string | null } | null = null
  #checking: ReturnType<typeof setInterval> | undefined

  constructor(text: Y.Text, { maxWait = MAX_WAIT_MS } = {}) {
    this.text = text
    this.#maxWait = maxWait
    this.#doc = text.doc!
    this.kinds = kindsOf(this.#doc)
    this.#copies = new Copies(text)
    this.undoer = new Y.UndoManager([text, this.kinds], {
      trackedOrigins: new Set([this]),
      deleteFilter: (item) => item.parent !== this.kinds,
    })
    this.undoer.on('stack-item-added', ({ stackItem }: { stackItem: { meta: Map<unknown, unknown> } }) =>
      stackItem.meta.set('selection', this.#before),
    )
    text.observe(this.#onText)
    this.kinds.observe(this.#onKinds)
    this.#doc.transact(() => this.#copies.settle('row'), 'row')
  }
  #onText = (event: Y.YTextEvent, tr: Y.Transaction) => {
    if (tr.origin !== this && this.#editor) this.#apply(deltaOf(event), touchesFormatting(tr))
  }
  #onKinds = (event: Y.YMapEvent<unknown>, tr: Y.Transaction) => {
    if (tr.origin !== this && this.#editor) this.#applyKinds(event.keysChanged)
  }

  /** Done by the CoEditing extension. */
  attach(editor: Editor) {
    this.#editor = editor
    editor.on('beforeTransaction', ({ transaction }) => {
      if (transaction.docChanged && !transaction.getMeta(META.row)) this.#remember(editor.state)
    })
    this.redraw()
  }
  /**
   * Done by the CoEditing extension when the editor closes. Afterwards the document has everything: what this
   * person wrote, and the rows that were held. `waiting` is false for good, so what is unsent can be sent.
   */
  destroy() {
    clearTimeout(this.#settling)
    this.#settling = undefined
    this.text.unobserve(this.#onText)
    this.kinds.unobserve(this.#onKinds)
    this.undoer.destroy()
    this.#editor = null
    this.#release()
  }

  // --- somebody else's edits ----------------------------------------------------
  /**
   * An update from another device. Waits while the person composes (accents, Chinese, Japanese): the
   * input method owns that text in the page, and changing it there cancels or doubles what it is composing.
   */
  receive(update: Uint8Array, origin: unknown) {
    this.#held.push([update, origin])
    if (!this.waiting) this.#release()
    else if (!this.#checking) {
      this.#heldSince = Date.now()
      this.#checking = setInterval(() => this.check(), CHECK_MS)
    }
  }
  get waiting(): boolean {
    const view = this.#editor?.view
    return Boolean((view?.editable && (this.#composing || view.composing)) || this.#settling)
  }
  #release() {
    clearInterval(this.#checking)
    this.#checking = undefined
    const held = this.#held.splice(0)
    if (!held.length) return
    const origin = held[0]![1]
    this.#doc.transact(() => {
      for (const [update, from] of held) Y.applyUpdate(this.#doc, update, from)
      this.#copies.settle(origin)
    }, origin)
  }
  /** The input method began, or wrote to the page. */
  composes() {
    this.#composing = true
    this.#look()
  }
  /** Remembers where the browser composes, for `#endDropped`. */
  #look() {
    const node = this.#focusNode()
    this.#composed = node && { node, text: node.textContent }
  }
  #focusNode() {
    return this.#editor!.view.dom.ownerDocument.getSelection()?.focusNode ?? null
  }
  /**
   * After an edit that is not from the input method, such as a command that splits the line. If it moved the
   * cursor out of the composed text, or changed that text, the browser has dropped the composition. It does
   * not say so.
   */
  #endDropped() {
    if (!this.#composing || !this.#composed) return
    const { node, text } = this.#composed
    if (this.#focusNode() !== node || node.textContent !== text) this.endUnreported()
  }
  /** The browser no longer composes and did not say so. This tells ProseMirror as well, which comes back here. */
  endUnreported() {
    if (!this.#composing && !this.#editor!.view.composing) return
    this.#editor!.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  }
  /**
   * The person may write again. The browser ended a composition when they no longer could, but ProseMirror does
   * not listen to that in a text that is only read, and would go on thinking that it composes.
   */
  editableAgain() {
    if (!this.#composing) this.endUnreported()
  }
  /** A composition ended. */
  composed() {
    this.#composing = false
    this.#composed = null
    clearTimeout(this.#settling)
    const isLate = this.#checking && Date.now() - this.#heldSince > this.#maxWait
    this.#settling = setTimeout(
      () => {
        this.#settling = undefined
        if (!this.waiting) this.#release()
      },
      isLate ? SETTLE_LATE_MS : SETTLE_MS,
    )
  }
  /** After every change, and now and then while rows are held: `waiting` can end without an event. */
  check(isSameText = false) {
    // Without an edit ProseMirror may still have drawn the text again, as after a click on Bold.
    if (isSameText && this.#composing) this.#look()
    if (this.#held.length && !this.waiting) this.composed()
  }

  #dispatch(tr: Transaction, state: EditorState) {
    if (!tr.docChanged) return
    // The cursor stays with the character before it, so that somebody typing at the same place does
    // not end up in the middle of this person's word. At the start of a line it stays with the line.
    const { selection } = state
    if (selection instanceof TextSelection) {
      const { from, to, empty, anchor, head, $from } = selection
      const start = tr.mapping.map(from, empty && $from.parentOffset > 0 ? -1 : 1)
      const end = empty ? start : Math.max(start, tr.mapping.map(to, -1))
      const near = (pos: number) => TextSelection.near(tr.doc.resolve(pos)).head // a deleted line leaves a place between lines
      const [a, b] = [near(start), near(end)]
      tr.setSelection(TextSelection.create(tr.doc, anchor <= head ? a : b, anchor <= head ? b : a))
    }
    // Bold that was switched on for the next letter stays on.
    tr.setStoredMarks(state.storedMarks)
    // Nobody writes because of a row. Tiptap would: it makes links, and if somebody deletes everything while
    // it is all selected here, it makes the empty line that is left a plain one.
    tr.setMeta(META.row, true).setMeta('addToHistory', false)
    tr.setMeta('preventAutolink', true).setMeta('preventClearDocument', true)
    this.#editor!.view.dispatch(tr)
  }

  #applyKinds(keys: Set<string>) {
    const { state } = this.#editor!
    const changed = new Set([...keys].map((key) => key.split(':')[0]!))
    const { tr } = state
    state.doc.forEach((_, pos, n) => {
      const id = this.ends[n]
      if (id !== undefined && changed.has(id)) setLine(tr, pos, lineAttributes(this.kinds, id))
    })
    this.#dispatch(tr, state)
  }

  #apply(delta: Change[], formatting: boolean) {
    const { state } = this.#editor!
    const { tr, schema } = state
    const type = schema.nodes.line!
    // A change that reaches the end gets an empty line behind it to work against. It stays if Yjs has no
    // last line's end: a new description, or people deleted different ones.
    const size = state.doc.content.size - state.doc.childCount - (this.#open ? 1 : 0)
    const reached = delta.reduce((n, op) => n + (op.retain ?? op.delete ?? 0), 0)
    const spare = this.#open || (reached >= size && delta.length > 0)
    if (spare && !this.#open) tr.insert(tr.doc.content.size, type.create())

    let i = 0
    for (let n = 0; n < delta.length; n++) {
      const { retain, delete: remove } = delta[n]!
      if (remove) {
        const [from, to] = [lineAt(tr.doc, i), lineAt(tr.doc, i + remove)]
        this.ends.splice(from.i, to.i - from.i)
        if (from.i !== to.i && from.start === i && to.start === i + remove) tr.delete(from.linePos, to.linePos)
        else {
          tr.step(new ReplaceStep(from.pos, to.pos, Slice.empty))
          if (from.i !== to.i) setLine(tr, from.linePos, to.line.attrs) // the end that is left is the last one
        }
      } else if (retain) {
        i += retain
      } else {
        // All that is inserted here, in one step.
        const at = lineAt(tr.doc, i)
        const lines: Node[] = []
        const ids: string[] = []
        let run: Node[] = []
        let length = 0
        for (; delta[n]?.insert !== undefined; n++) {
          const { insert, attributes } = delta[n]!
          length += typeof insert === 'string' ? insert.length : 1
          if (!isLineEnd(insert)) run.push(nodeOf(schema, insert, attributes))
          else {
            lines.push(type.create(lineAttributes(this.kinds, insert.l), Fragment.from(run)))
            ids.push(insert.l)
            run = []
          }
        }
        n--
        this.ends = [...this.ends.slice(0, at.i), ...ids, ...this.ends.slice(at.i)] // splice(...) fails for very many
        const rest = Fragment.from(run)
        if (!lines.length) tr.step(new ReplaceStep(at.pos, at.pos, new Slice(rest, 0, 0)))
        else if (at.start === i && !run.length)
          tr.insert(at.linePos, lines) // whole lines
        else {
          const all = Fragment.from([...lines, type.create(at.line.attrs, rest)])
          tr.step(new ReplaceStep(at.pos, at.pos, new Slice(all, 1, 1)))
          setLine(tr, at.linePos, lines[0]!.attrs)
        }
        i += length
      }
    }
    if (spare) {
      const last = tr.doc.lastChild!
      this.#open = last.content.size > 0 || tr.doc.childCount === 1
      if (!this.#open) tr.delete(tr.doc.content.size - last.nodeSize, tr.doc.content.size)
    }
    if (formatting) this.#marks(tr)
    this.#dispatch(tr, state)
  }
  /**
   * Yjs keeps bold as a mark where it begins and one where it ends. If one of them goes, words far from
   * the change can become bold or lose it, and what Yjs says changed does not always show that.
   */
  #marks(tr: Transaction) {
    const { doc } = this.drawn()
    let pos = 0
    for (let i = 0; i < doc.childCount; i++) {
      const [want, have] = [doc.child(i), tr.doc.child(i)]
      if (!want.content.eq(have.content)) {
        const start = pos + 1
        tr.removeMark(start, start + have.content.size)
        want.forEach((node, offset) => {
          for (const mark of node.marks) tr.addMark(start + offset, start + offset + node.nodeSize, mark)
        })
      }
      pos += have.nodeSize
    }
  }

  /** The document as Yjs has it. */
  drawn(): { doc: Node; ends: string[]; open: boolean } {
    const { schema } = this.#editor!
    const lines: Node[] = []
    const ends: string[] = []
    let run: Node[] = []
    const end = (attrs: LineAttributes) => {
      lines.push(schema.nodes.line!.create(attrs, Fragment.from(run)))
      run = []
    }
    for (const { insert, attributes } of this.text.toDelta() as Change[]) {
      if (!isLineEnd(insert)) run.push(nodeOf(schema, insert, attributes))
      else {
        end(lineAttributes(this.kinds, insert.l))
        ends.push(insert.l)
      }
    }
    const open = run.length > 0 || !lines.length
    if (open) end(LINE)
    return { doc: schema.nodes.doc!.create(null, lines), ends, open }
  }
  /** Makes the editor show what Yjs has. */
  redraw() {
    const { state } = this.#editor!
    const { doc: next, ends, open } = this.drawn()
    this.ends = ends
    this.#open = open
    const from = state.doc.content.findDiffStart(next.content)
    if (from === null) return
    let { a, b } = state.doc.content.findDiffEnd(next.content)!
    const overlap = from - Math.min(a, b)
    if (overlap > 0) {
      a += overlap
      b += overlap
    }
    this.#dispatch(state.tr.replace(from, a, next.slice(from, b)), state)
  }

  // --- this person's edits --------------------------------------------------------
  /** Before a transaction is shown: where the person was, for undo. */
  #remember(state: EditorState) {
    const at = (pos: number, assoc: number) =>
      Y.createRelativePositionFromTypeIndex(this.text, Math.min(indexOf(state.doc, pos), this.text.length), assoc)
    const { anchor, head } = state.selection
    this.#before = { anchor: at(anchor, anchor > head ? -1 : 0), head: at(head, head > anchor ? -1 : 0) }
  }
  #restore(where: Where | undefined) {
    if (!where || !this.#editor) return
    const { state, view } = this.#editor
    const [anchor, head] = [where.anchor, where.head].map((relative) => {
      const found = Y.createAbsolutePositionFromRelativePosition(relative, this.#doc)
      return found && lineAt(state.doc, Math.min(found.index, state.doc.content.size - state.doc.childCount - 1)).pos
    })
    if (anchor == null || head == null) return
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)).scrollIntoView())
  }

  /**
   * Undo or redo of this person's last step. Yjs does the text; `Copies` adds what it cannot. Line
   * attributes are done here: one goes back only if this person's change is still the one that counts.
   */
  step(what: 'undo' | 'redo') {
    if (!this.#editor) return // closed meanwhile
    const { undoer } = this
    const doc = this.#doc
    const [stack, back, flag] =
      what === 'undo'
        ? (['undoStack', 'redoStack', 'undoing'] as const)
        : (['redoStack', 'undoStack', 'redoing'] as const)
    while (undoer[stack].length) {
      const item = undoer[stack].at(-1)!
      const step = item as unknown as UndoStep
      const rest = undoer[stack].slice(0, -1)
      this.#copies.prepare(step)
      this.#remember(this.#editor!.state)
      const kinds: KindChange[] = []
      let done = false
      try {
        doc.transact((tr) => {
          const since = Y.getState(doc.store, doc.clientID)
          undoer[stack] = [item] // only this one: Yjs goes on to the next if one changes nothing in the text
          done = undoer[what]() !== null
          undoer[stack] = rest
          this.#copies.record(tr, step, since)
          for (const { key, from, to } of (step.meta.get('kinds') as KindChange[] | undefined) ?? []) {
            if (this.kinds.get(key) !== to || this.kinds._map.get(key)!.id.client !== doc.clientID) continue
            this.kinds.set(key, from)
            kinds.push({ key, from: to, to: from })
          }
          undoer[flag] = true // Yjs files the transaction when it ends, as something to redo or to undo
        }, undoer)
      } finally {
        undoer[flag] = false
      }
      if (kinds.length) undoer[back].at(-1)!.meta.set('kinds', kinds)
      if (!done && !kinds.length) continue
      this.#endDropped() // before the cursor moves, which looks anew where the browser composes
      return this.#restore(step.meta.get('selection') as Where | undefined)
    }
  }

  /** Writes what the person did into Yjs. */
  write(transactions: Transaction[]) {
    const own = transactions.filter((tr) => tr.docChanged && !tr.getMeta(META.row))
    if (!own.length) return
    // One composition is one step of undo, however long it takes, with the text it ends in.
    const composing = this.waiting
    this.undoer.captureTimeout = composing && this.#composedBefore ? Infinity : 500
    this.#composedBefore = composing
    if (own.some((tr) => tr.getMeta('paste') || tr.getMeta(META.ownStep))) this.undoer.stopCapturing()
    this.#broken = false
    this.#changed = []
    let formatting = false
    this.#doc.transact((ytr) => {
      if (this.#open) {
        this.#lineEnd(this.text.length, this.ends.length)
        this.#open = false
      }
      for (const tr of own) tr.steps.forEach((step, i) => this.#writeStep(step, tr.docs[i]!, tr.docs[i + 1] ?? tr.doc))
      formatting = touchesFormatting(ytr)
    }, this)
    if (this.#changed.length) {
      const { meta } = this.undoer.undoStack.at(-1)!
      const kinds = new Map(
        ((meta.get('kinds') as KindChange[] | undefined) ?? []).map((change) => [change.key, change]),
      )
      for (const { key, from, to } of this.#changed)
        kinds.set(key, { key, from: kinds.has(key) ? kinds.get(key)!.from : from, to })
      meta.set('kinds', [...kinds.values()])
    }
    if (this.#broken) this.redraw()
    else if (formatting) {
      const { state } = this.#editor!
      const { tr } = state
      this.#marks(tr)
      this.#dispatch(tr, state)
    }
    if (!transactions[0]!.getMeta('composition')) this.#endDropped()
  }

  #lineEnd(index: number, line: number, attrs: Attributes = {}) {
    const { clientID, store } = this.#doc
    const id = `${clientID.toString(36)}.${Y.getState(store, clientID).toString(36)}`
    this.text.insertEmbed(index, { l: id })
    for (const [key, value] of Object.entries(attrs)) this.kinds.set(`${id}:${key}`, value)
    this.ends.splice(line, 0, id)
  }

  #writeStep(step: Step, before: Node, after: Node) {
    const ranges: [number, number, number, number][] = []
    step.getMap().forEach((...range) => ranges.push(range))
    // A step that changes no positions: marks, or a line's attributes.
    const { from: markFrom, to: markTo, pos = 0 } = step as { from?: number; to?: number; pos?: number }
    const from = ranges[0]?.[0] ?? markFrom ?? pos
    const to = ranges.at(-1)?.[1] ?? markTo ?? pos + 1
    const newTo = ranges.at(-1)?.[3] ?? to
    // The lines around the change, before and after it.
    const first = Math.min(before.resolve(from).index(0), before.childCount - 1)
    const lastBefore = before.childCount - 1
    const lastAfter = after.childCount - 1
    const below = Math.max(
      0,
      Math.min(lastBefore - before.resolve(to).index(0), lastAfter - after.resolve(newTo).index(0)),
    )
    let old = charsOf(before, first, lastBefore - below)
    const now = charsOf(after, first, lastAfter - below)
    let base = 0
    for (let i = 0; i < first; i++) base += before.child(i).content.size + 1

    const { text } = this
    const endsIn = (chars: Char[]) => chars.filter(isEnd).length
    const remove = (at: number, n: number) => {
      if (n <= 0) return
      text.delete(base + at, n)
      this.ends.splice(first + endsIn(old.slice(0, at)), endsIn(old.slice(at, at + n)))
      old.splice(at, n)
    }
    const insert = (at: number, chars: Char[]) => {
      let line = first + endsIn(old.slice(0, at))
      // In runs, so that a word stays in one piece.
      for (let i = 0, end; i < chars.length; i = end) {
        const char = chars[i]!
        const index = base + at + i
        end = i + 1
        if (isEnd(char)) this.#lineEnd(index, line++, char.attrs)
        else if (char.object !== undefined) text.insertEmbed(index, char.object as object, { ...char.attrs })
        else {
          const goesOn = (next: Char) => !isEnd(next) && next.object === undefined && same(next.attrs, char.attrs)
          while (end < chars.length && goesOn(chars[end]!)) end++
          const run = chars.slice(i, end).map(({ ch }) => ch)
          text.insert(index, run.join(''), { ...char.attrs })
        }
      }
      old = [...old.slice(0, at), ...chars, ...old.slice(at)]
    }
    for (const [a, b, c, d] of ranges.reverse()) {
      let [s, e] = [indexOf(before, a) - base, indexOf(before, b) - base]
      let [ns, ne] = [indexOf(after, c) - base, indexOf(after, d) - base]
      while (s < e && ns < ne && old[s]!.ch === now[ns]!.ch) {
        s++
        ns++
      }
      while (s < e && ns < ne && old[e - 1]!.ch === now[ne - 1]!.ch) {
        e--
        ne--
      }
      // Never half an emoji: Yjs would replace both halves.
      if (s > 0 && (isLow(old[s]?.ch) || isLow(now[ns]?.ch))) {
        s--
        ns--
      }
      if (isLow(old[e]?.ch) || isLow(now[ne]?.ch)) {
        e++
        ne++
      }
      const added = now.slice(ns, ne)
      const firstAdded = added.findIndex(isEnd)
      const firstRemoved = old.slice(s, e).findIndex(isEnd)
      if (s === e && old[s] && isEnd(old[s]!) && firstAdded >= 0) {
        // Enter at the end of a line: the line keeps its own end, and with it what others do to the
        // line meanwhile, such as ticking it. The new end belongs to the new line.
        insert(s + 1, [...added.slice(firstAdded + 1), now[ne]!])
        insert(s, added.slice(0, firstAdded))
      } else if (!added.length && old[e] && isEnd(old[e]!) && firstRemoved >= 0) {
        // The same backwards, for a deletion up to the end of a line.
        const n = s + firstRemoved
        remove(n + 1, e - n)
        remove(s, n - s)
      } else {
        remove(s, e - s)
        insert(s, added)
      }
    }

    // What stayed, but carries something else now.
    let run: { from: number; to: number; change: Attributes } | undefined
    const format = () => {
      if (run) text.format(base + run.from, run.to - run.from, run.change)
      run = undefined
    }
    let line = first
    now.forEach((char, i) => {
      const id = isEnd(char) ? this.ends[line++]! : null
      const was = old[i]!
      if (same(char.attrs, was.attrs)) return format()
      const change = changeOf(was.attrs, char.attrs)
      if (id !== null) {
        for (const [name, value] of Object.entries(change)) {
          const normal = LINE[name as keyof LineAttributes]
          const key = `${id}:${name}`
          this.#changed.push({ key, from: this.kinds.get(key) ?? normal, to: value ?? normal })
          this.kinds.set(key, value ?? normal)
        }
        return format()
      }
      if (run?.to === i && same(run.change, change)) {
        run.to++
        return
      }
      format()
      run = { from: i, to: i + 1, change }
    })
    format()
    // Also if something changed in a way that is not written here, such as the name in a mention.
    if (now.some((char, i) => char.broken || char.ch !== old[i]!.ch)) this.#broken = true
  }
}
