// The binding: an editor whose document is a list of lines, kept as one Y.Text. A line ends in a
// Y.Map with the line's attributes: a character of its own, called newline below. Attributes as
// formatting of a "\n" do not work: in Yjs formatting also takes what somebody inserts right behind it
// at the same time, so ticking an item ticked the one added after it.
// Runs in browsers and, for the older cases, in jsdom.
//
// Local edits are written step by step, remote ones applied from Yjs's own delta. Neither side ever
// compares or redraws the whole document, so an edit touches only what it changed.
import { Extension } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import * as Y from 'yjs'

export const LINE = { kind: 'text', indent: 0, checked: false }
export const KINDS = ['text', 'heading', 'bullet', 'number', 'check', 'code']
export const MAX_INDENT = 8

// --- attributes ---------------------------------------------------------------
// In Yjs only what differs from the default is written. What somebody else's (or a newer) app wrote
// is checked here, because the editor must be able to show any row.
const valid = {
  kind: (v) => (KINDS.includes(v) ? v : LINE.kind),
  indent: (v) => (Number.isInteger(v) ? Math.min(Math.max(v, 0), MAX_INDENT) : LINE.indent),
  checked: (v) => v === true,
}
/** A line's attributes from its Y.Map. */
const lineAttrs = (map) => Object.fromEntries(Object.keys(LINE).map((key) => [key, map?.has(key) ? valid[key](map.get(key)) : LINE[key]]))
const marksOf = (schema, attrs = {}) =>
  Object.entries(attrs).filter(([name, value]) => schema.marks[name] && value !== null).map(([name, value]) => schema.marks[name].create(value))
const sorted = (attrs) => Object.fromEntries(Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : 1)))
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b)

// --- positions ----------------------------------------------------------------
// A line takes its length + 2 in the editor and its length + 1 in Yjs.
const indexOf = (doc, pos) => {
  const $pos = doc.resolve(pos)
  return pos - $pos.index(0) - $pos.depth
}
/** The line an index is in. An index is at most the length of the text without its last newline. */
function lineAt(doc, index) {
  let [start, linePos] = [0, 0]
  for (let i = 0; i < doc.childCount; i++) {
    const line = doc.child(i)
    if (index <= start + line.content.size) return { i, line, linePos, pos: linePos + 1 + index - start, start }
    start += line.content.size + 1
    linePos += line.nodeSize
  }
  throw new RangeError(`index ${index} is not in the document`)
}

/** Every character of some lines, with what it carries. Characters of one run share the object. */
function charsOf(doc, first, last) {
  const out = []
  for (let i = first; i <= last; i++) {
    const line = doc.child(i)
    line.forEach((node) => {
      const attrs = sorted(Object.fromEntries(node.marks.map((m) => [m.type.name, m.attrs])))
      // A newline inside a line cannot be: it would be a line. `writeStep` has the editor redrawn.
      for (let j = 0; j < node.text.length; j++) out.push(node.text[j] === '\n' ? { ch: ' ', attrs, broken: true } : { ch: node.text[j], attrs })
    })
    out.push({ ch: '\n', attrs: sorted(Object.fromEntries(Object.entries(line.attrs).filter(([key, value]) => key in LINE && value !== LINE[key]))) })
  }
  return out
}
const isLow = (ch) => ch >= '\udc00' && ch <= '\udfff'

export class LineBinding {
  ends = [] // the Y.Map of every line
  held = [] // rows that arrived while the person was composing
  #before // the selection before the transaction that is being written

  constructor(ytext) {
    this.ytext = ytext
    this.undo = new Y.UndoManager(ytext, { trackedOrigins: new Set([this]) })
    const remember = ({ stackItem }) => { if (!stackItem.meta.has(this)) stackItem.meta.set(this, this.#before) }
    this.undo.on('stack-item-added', remember)
    this.undo.on('stack-item-popped', ({ stackItem }) => this.#restore(stackItem.meta.get(this)))
    this.observer = (events, tr) => { if (tr.origin !== this && this.editor) this.#apply(events) }
    ytext.observeDeep(this.observer)
  }
  attach(editor) {
    this.editor = editor
    editor.on('beforeTransaction', ({ transaction }) => { if (transaction.docChanged && !transaction.getMeta('row')) this.remember(editor.state) })
    this.redraw()
  }
  destroy() { clearTimeout(this.timer); this.ytext.unobserveDeep(this.observer); this.undo.destroy(); this.editor = null }

  // --- somebody else's edits ----------------------------------------------------
  /**
   * An update from another device. Waits while the person composes (accents, Chinese, Japanese): the
   * input method owns that text in the page, and changing it there cancels or doubles what it is composing.
   */
  receive(update, origin) {
    this.held.push([update, origin])
    if (!this.waiting) this.release()
  }
  get waiting() { return Boolean(this.hold !== false && (this.editor?.view.composing || this.timer)) }
  release() {
    const { doc } = this.ytext
    if (!this.held.length) return
    const held = this.held.splice(0)
    doc.transact(() => { for (const [update, origin] of held) Y.applyUpdate(doc, update, origin) }, held[0][1])
  }
  /** ProseMirror reads the composed text from the page shortly after the composition ends. */
  composed() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!this.editor || this.waiting) return
      this.release()
    }, 60)
  }

  #dispatch(tr, state) {
    if (!tr.docChanged) return
    // The cursor stays with the character before it, so that somebody typing at the same place does
    // not end up in the middle of this person's word. At the start of a line it stays with the line.
    const { selection } = state
    if (selection instanceof TextSelection) {
      const { from, to, empty, anchor, head, $from } = selection
      const start = tr.mapping.map(from, empty && $from.parentOffset > 0 ? -1 : 1)
      const end = empty ? start : Math.max(start, tr.mapping.map(to, -1))
      const near = (pos) => TextSelection.near(tr.doc.resolve(pos)).head // a deleted line leaves a place between lines
      const [a, b] = [near(start), near(end)]
      tr.setSelection(TextSelection.create(tr.doc, anchor <= head ? a : b, anchor <= head ? b : a))
    }
    // Bold that was switched on for the next letter stays on.
    tr.setStoredMarks(state.storedMarks)
    this.editor.view.dispatch(tr.setMeta('row', true).setMeta('addToHistory', false).setMeta('preventAutolink', true))
  }

  #apply(events) {
    const { state } = this.editor
    const { tr, schema } = state
    const { line: type } = schema.nodes
    const setLine = (pos, attrs) => {
      const line = tr.doc.nodeAt(pos)
      for (const [key, value] of Object.entries(attrs)) if (line.attrs[key] !== value) tr.setNodeAttribute(pos, key, value)
    }
    const delta = events.find((event) => event.target === this.ytext)?.delta ?? []
    // A change that reaches the end gets an empty line behind it to work against. It stays if Yjs has no
    // last newline: a new description, or people deleted different ones.
    const size = state.doc.content.size - state.doc.childCount - (this.open ? 1 : 0)
    const reached = delta.reduce((n, op) => n + (op.retain ?? op.delete ?? 0), 0)
    const spare = this.open || (reached >= size && delta.length > 0)
    if (spare && !this.open) tr.insert(tr.doc.content.size, type.create())

    let i = 0
    for (let n = 0; n < delta.length; n++) {
      const { retain, delete: remove, attributes } = delta[n]
      if (remove) {
        const [from, to] = [lineAt(tr.doc, i), lineAt(tr.doc, i + remove)]
        this.ends.splice(from.i, to.i - from.i)
        if (from.i !== to.i && from.start === i && to.start === i + remove) tr.delete(from.linePos, to.linePos)
        else {
          tr.step(new ReplaceStep(from.pos, to.pos, Slice.empty))
          if (from.i !== to.i) setLine(from.linePos, to.line.attrs) // the newline that is left is the last one
        }
      } else if (retain) {
        const end = i + retain
        while (attributes && i < end) {
          const { line, pos, start } = lineAt(tr.doc, i)
          const stop = Math.min(end, start + line.content.size)
          if (stop > i)
            for (const [name, value] of Object.entries(attributes)) {
              if (!schema.marks[name]) continue
              if (value === null) tr.removeMark(pos, pos + stop - i, schema.marks[name])
              else tr.addMark(pos, pos + stop - i, schema.marks[name].create(value))
            }
          i = stop + 1
        }
        i = end
      } else {
        // All that is inserted here, in one step.
        const at = lineAt(tr.doc, i)
        const [lines, maps] = [[], []]
        let [run, length] = [[], 0]
        for (; delta[n]?.insert !== undefined; n++) {
          const { insert, attributes: marks } = delta[n]
          length += insert.length ?? 1
          if (typeof insert === 'string') run.push(schema.text(insert, marksOf(schema, marks)))
          else { lines.push(type.create(lineAttrs(insert), Fragment.from(run))); maps.push(insert); run = [] }
        }
        n--
        this.ends = [...this.ends.slice(0, at.i), ...maps, ...this.ends.slice(at.i)] // splice(...) fails for very many
        const rest = Fragment.from(run)
        if (!lines.length) tr.step(new ReplaceStep(at.pos, at.pos, new Slice(rest, 0, 0)))
        else if (at.start === i && !run.length) tr.insert(at.linePos, lines) // whole lines
        else {
          tr.step(new ReplaceStep(at.pos, at.pos, new Slice(Fragment.from([...lines, type.create(at.line.attrs, rest)]), 1, 1)))
          setLine(at.linePos, lines[0].attrs)
        }
        i += length
      }
    }
    if (spare) {
      const last = tr.doc.lastChild
      this.open = last.content.size > 0 || tr.doc.childCount === 1
      if (!this.open) tr.delete(tr.doc.content.size - last.nodeSize, tr.doc.content.size)
    }
    const changed = new Set(events.map((event) => event.target))
    changed.delete(this.ytext)
    if (changed.size) tr.doc.forEach((_, pos, n) => { if (changed.has(this.ends[n])) setLine(pos, lineAttrs(this.ends[n])) })
    this.#dispatch(tr, state)
  }

  /** The document as Yjs has it. */
  drawn() {
    const { schema } = this.editor
    const [lines, ends] = [[], []]
    let run = []
    const end = (map) => { lines.push(schema.nodes.line.create(lineAttrs(map), Fragment.from(run))); run = [] }
    for (const { insert, attributes } of this.ytext.toDelta())
      if (typeof insert === 'string') run.push(schema.text(insert, marksOf(schema, attributes)))
      else { end(insert); ends.push(insert) }
    const open = run.length > 0 || !lines.length
    if (open) end()
    return { doc: schema.nodes.doc.create(null, lines), ends, open }
  }
  redraw() {
    const { state } = this.editor
    const { doc: next, ends, open } = this.drawn()
    Object.assign(this, { ends, open })
    const from = state.doc.content.findDiffStart(next.content)
    if (from === null) return
    let { a, b } = state.doc.content.findDiffEnd(next.content)
    const overlap = from - Math.min(a, b)
    if (overlap > 0) { a += overlap; b += overlap }
    this.#dispatch(state.tr.replace(from, a, next.slice(from, b)), state)
  }

  // --- this person's edits --------------------------------------------------------
  /** Before a transaction is shown: where the person was, for undo. */
  remember(state) {
    const at = (pos, assoc) => Y.createRelativePositionFromTypeIndex(this.ytext, Math.min(indexOf(state.doc, pos), this.ytext.length), assoc)
    const { anchor, head } = state.selection
    this.#before = { anchor: at(anchor, anchor > head ? -1 : 0), head: at(head, head > anchor ? -1 : 0) }
  }
  #restore(where) {
    if (!where || !this.editor) return
    const { state, view } = this.editor
    const [anchor, head] = [where.anchor, where.head].map((relative) => {
      const found = Y.createAbsolutePositionFromRelativePosition(relative, this.ytext.doc)
      return found && lineAt(state.doc, Math.min(found.index, state.doc.content.size - state.doc.childCount - 1)).pos
    })
    if (anchor != null && head != null) view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)).scrollIntoView())
  }

  write(transactions) {
    const own = transactions.filter((tr) => tr.docChanged && !tr.getMeta('row'))
    if (!own.length) return
    // One composition is one step of undo, however long it takes, with the text it ends in.
    const composing = Boolean(this.editor.view.composing || this.timer)
    this.undo.captureTimeout = composing && this.composedBefore ? Infinity : 500
    this.composedBefore = composing
    if (own.some((tr) => tr.getMeta('paste'))) this.undo.stopCapturing()
    this.broken = false
    this.ytext.doc.transact(() => {
      if (this.open) { this.#newline(this.ytext.length, this.ends.length); this.open = false }
      for (const tr of own) tr.steps.forEach((step, i) => this.#writeStep(step, tr.docs[i], tr.docs[i + 1] ?? tr.doc))
    }, this)
    if (this.broken) this.redraw()
  }

  #newline(index, line, attrs = {}) {
    const map = new Y.Map(Object.entries(attrs))
    this.ytext.insertEmbed(index, map)
    this.ends.splice(line, 0, map)
  }

  #writeStep(step, before, after) {
    const ranges = []
    step.getMap().forEach((...range) => ranges.push(range))
    const from = ranges[0]?.[0] ?? step.from ?? step.pos
    const to = ranges.at(-1)?.[1] ?? step.to ?? step.pos + 1
    const newTo = ranges.at(-1)?.[3] ?? to
    // The lines around the change, before and after it.
    const first = Math.min(before.resolve(from).index(0), before.childCount - 1)
    const below = Math.max(0, Math.min(before.childCount - 1 - before.resolve(to).index(0), after.childCount - 1 - after.resolve(newTo).index(0)))
    let old = charsOf(before, first, before.childCount - 1 - below)
    const now = charsOf(after, first, after.childCount - 1 - below)
    let base = 0
    for (let i = 0; i < first; i++) base += before.child(i).content.size + 1

    const { ytext } = this
    const newlines = (chars) => chars.filter((c) => c.ch === '\n').length
    const remove = (at, n) => {
      if (n <= 0) return
      ytext.delete(base + at, n)
      this.ends.splice(first + newlines(old.slice(0, at)), newlines(old.slice(at, at + n)))
      old.splice(at, n)
    }
    const insert = (at, chars) => {
      let line = first + newlines(old.slice(0, at))
      for (let i = 0, end; i < chars.length; i = end) { // in runs, so that a word stays in one piece
        end = i + 1
        if (chars[i].ch === '\n') { this.#newline(base + at + i, line++, chars[i].attrs); continue }
        for (; end < chars.length && chars[end].ch !== '\n' && same(chars[end].attrs, chars[i].attrs); end++);
        ytext.insert(base + at + i, chars.slice(i, end).map((c) => c.ch).join(''), { ...chars[i].attrs })
      }
      old = [...old.slice(0, at), ...chars, ...old.slice(at)]
    }
    for (const [a, b, c, d] of ranges.reverse()) {
      let [s, e, ns, ne] = [indexOf(before, a) - base, indexOf(before, b) - base, indexOf(after, c) - base, indexOf(after, d) - base]
      while (s < e && ns < ne && old[s].ch === now[ns].ch) { s++; ns++ }
      while (s < e && ns < ne && old[e - 1].ch === now[ne - 1].ch) { e--; ne-- }
      // Never half an emoji: Yjs would replace both halves.
      if (s > 0 && (isLow(old[s]?.ch) || isLow(now[ns]?.ch))) { s--; ns-- }
      if (isLow(old[e]?.ch) || isLow(now[ne]?.ch)) { e++; ne++ }
      const added = now.slice(ns, ne)
      const newline = (chars) => chars.findIndex((x) => x.ch === '\n')
      if (s === e && old[s]?.ch === '\n' && newline(added) >= 0) {
        // Enter at the end of a line: the line keeps its own newline, and with it what others do to
        // the line meanwhile, such as ticking it. The new newline belongs to the new line.
        const n = newline(added)
        insert(s + 1, [...added.slice(n + 1), now[ne]])
        insert(s, added.slice(0, n))
      } else if (!added.length && old[e]?.ch === '\n' && newline(old.slice(s, e)) >= 0) {
        // The same backwards, for a deletion up to the end of a line.
        const n = s + newline(old.slice(s, e))
        remove(n + 1, e - n)
        remove(s, n - s)
      } else {
        remove(s, e - s)
        insert(s, added)
      }
    }
    // What stayed, but carries something else now.
    let run
    const format = () => { if (run) ytext.format(base + run.from, run.to - run.from, run.change); run = null }
    let line = first
    now.forEach(({ ch, attrs }, i) => {
      const map = ch === '\n' && this.ends[line++]
      if (same(attrs, old[i].attrs)) return format()
      const change = Object.fromEntries([
        ...Object.keys(old[i].attrs).filter((key) => !(key in attrs)).map((key) => [key, null]),
        ...Object.entries(attrs).filter(([key, value]) => !same(value, old[i].attrs[key]))])
      if (map) {
        for (const [key, value] of Object.entries(change)) if (value === null) map.delete(key); else map.set(key, value)
        return format()
      }
      if (run?.to === i && same(run.change, change)) return void run.to++
      format()
      run = { from: i, to: i + 1, change }
    })
    format()
    if (now.some((c) => c.broken)) this.broken = true
  }
}

/** The extension. `binding` is a LineBinding; give it what arrives with `binding.receive`. */
export const CoEditing = Extension.create({
  name: 'coEditing',
  priority: 1000,
  addOptions: () => ({ binding: null }),
  onCreate() { this.options.binding.attach(this.editor) },
  onDestroy() { this.options.binding.destroy() },
  onTransaction({ transaction, appendedTransactions = [] }) { this.options.binding.write([transaction, ...appendedTransactions]) },
  addCommands() {
    const step = (what) => () => ({ editor, dispatch }) => {
      const { undo } = this.options.binding
      if (editor.view.composing || !undo[what === 'undo' ? 'canUndo' : 'canRedo']()) return false
      // Outside the command's own transaction, which would be dispatched on a document that is gone.
      if (dispatch) queueMicrotask(() => { this.options.binding.remember(editor.state); undo[what]() })
      return true
    }
    return { undo: step('undo'), redo: step('redo') }
  },
  addKeyboardShortcuts() {
    const run = (what) => () => { this.editor.commands[what](); return true }
    return { 'Mod-z': run('undo'), 'Shift-Mod-z': run('redo'), 'Mod-y': run('redo') }
  },
  addProseMirrorPlugins() {
    const { binding } = this.options
    return [new Plugin({ props: { handleDOMEvents: {
      compositionend: () => { binding.composed(); return false },
      // The undo of the menu bar.
      beforeinput: (_, event) => {
        const what = { historyUndo: 'undo', historyRedo: 'redo' }[event.inputType]
        if (!what) return false
        event.preventDefault()
        this.editor.commands[what]()
        return true
      },
    } } })]
  },
})
