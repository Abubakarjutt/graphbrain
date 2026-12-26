// The binding: an editor whose document is a list of lines, kept as one Y.Text. A line ends in an
// embed, a character of its own, called newline below. It holds only an id. A mention is an embed too, see
// objects.mjs: one character in Yjs and one position in the editor. The line's attributes are in
// a Y.Map beside the text, under that id. Attributes as formatting of a "\n" do not work: in Yjs
// formatting also takes what somebody inserts right behind it at the same time, so ticking an item
// ticked the one added after it. And a newline that is deleted and brought back is a copy: with the id
// it is still the same line, with what others did to it meanwhile.
// Runs in browsers and, for the older cases, in jsdom.
//
// Local edits are written step by step, remote ones applied from Yjs's own delta. Neither side ever
// compares or redraws the whole document, so an edit touches only what it changed.
import { Extension } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { ReplaceStep } from '@tiptap/pm/transform'
import * as Y from 'yjs'
import { Copies } from './copies.mjs'
import { isLineEnd, isMention, mentionText } from './objects.mjs'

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
const marksOf = (schema, attrs = {}) =>
  Object.entries(attrs).filter(([name, value]) => schema.marks[name] && value !== null).map(([name, value]) => schema.marks[name].create(value))
/** What is inside a line: a piece of text, or an object. */
const nodeOf = (schema, insert, attrs) => {
  const marks = marksOf(schema, attrs)
  if (typeof insert === 'string') return schema.text(insert, marks)
  if (isMention(insert)) return schema.nodes.mention.create({ id: insert.m, label: mentionText(insert).slice(1) }, null, marks)
  return schema.nodes.unknown.create({ data: insert instanceof Y.AbstractType ? insert.toJSON() : insert }, null, marks)
}
const objectOf = ({ type, attrs }) => (type.name === 'mention' ? { m: attrs.id, n: attrs.label } : attrs.data)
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

/**
 * Every character of some lines, with what it carries. Characters of one run share the object. The `ch` of
 * an object in the text is only there to compare it by.
 */
function charsOf(doc, first, last) {
  const out = []
  for (let i = first; i <= last; i++) {
    const line = doc.child(i)
    line.forEach((node) => {
      const attrs = sorted(Object.fromEntries(node.marks.map((m) => [m.type.name, m.attrs])))
      if (!node.isText) { const object = objectOf(node); return void out.push({ ch: `\0${JSON.stringify(object)}`, object, attrs }) }
      // A newline inside a line cannot be: it would be a line. `writeStep` has the editor redrawn.
      for (let j = 0; j < node.text.length; j++) out.push(node.text[j] === '\n' ? { ch: ' ', attrs, broken: true } : { ch: node.text[j], attrs })
    })
    out.push({ ch: '\n', attrs: sorted(Object.fromEntries(Object.entries(line.attrs).filter(([key, value]) => key in LINE && value !== LINE[key]))) })
  }
  return out
}
const isLow = (ch) => ch >= '\udc00' && ch <= '\udfff'

const setLine = (tr, pos, attrs) => {
  const line = tr.doc.nodeAt(pos)
  for (const [key, value] of Object.entries(attrs)) if (line.attrs[key] !== value) tr.setNodeAttribute(pos, key, value)
}

/**
 * What changed in the text, as Yjs's own `event.delta` gives it, but only read. That one also deletes
 * marks that look unneeded, in this document alone, and then people see different words bold. Formatting
 * that changed on text that stays is not in here: #marks does that.
 */
function deltaOf(event) {
  const delta = [], marks = {}
  let last = {}
  const add = (kind, value, attributes) => {
    if (last[kind] !== undefined && (kind !== 'insert' || (typeof value === 'string' && typeof last.insert === 'string' && JSON.stringify(attributes) === JSON.stringify(last.attributes)))) last[kind] += value
    else delta.push(last = { [kind]: value, ...(attributes && { attributes }) })
  }
  for (let item = event.target._start; item; item = item.right) {
    const { content } = item
    if (content instanceof Y.ContentFormat) {
      if (!item.deleted) { if (content.value === null) delete marks[content.key]; else marks[content.key] = content.value }
    } else if (!item.countable) continue
    else if (event.adds(item)) {
      if (!item.deleted) add('insert', content instanceof Y.ContentString ? content.str : content.getContent()[0], Object.keys(marks).length ? { ...marks } : undefined)
    } else if (event.deletes(item)) add('delete', item.length)
    else if (!item.deleted) add('retain', item.length)
  }
  if (last.retain) delta.pop()
  return delta
}
function touchesFormatting(tr) {
  const { store } = tr.doc
  let found = false
  const look = (item) => { if (item.content instanceof Y.ContentFormat) found = true }
  Y.iterateDeletedStructs(tr, tr.deleteSet, look)
  for (const [client, structs] of store.clients) {
    const since = tr.beforeState.get(client) ?? 0
    for (let i = structs.length - 1; !found && i >= 0 && structs[i].id.clock >= since; i--) look(structs[i])
  }
  return found
}

export class LineBinding {
  ends = [] // the id of every line
  held = [] // rows that arrived while the person was composing
  #before // the selection before the transaction that is being written

  constructor(ytext) {
    this.ytext = ytext
    this.kinds = ytext.doc.getMap('kinds')
    this.copies = new Copies(ytext)
    this.undo = new Y.UndoManager([ytext, this.kinds], { trackedOrigins: new Set([this]), deleteFilter: (item) => item.parent !== this.kinds })
    this.undo.on('stack-item-added', ({ stackItem }) => stackItem.meta.set('selection', this.#before))
    this.observer = (event, tr) => { if (tr.origin !== this && this.editor) this.#apply(deltaOf(event), touchesFormatting(tr)) }
    this.kindsObserver = (event, tr) => { if (tr.origin !== this && this.editor) this.#applyKinds(event.keysChanged) }
    ytext.observe(this.observer)
    this.kinds.observe(this.kindsObserver)
    ytext.doc.transact(() => this.copies.settle('row'), 'row')
  }
  attach(editor) {
    this.editor = editor
    editor.on('beforeTransaction', ({ transaction }) => { if (transaction.docChanged && !transaction.getMeta('row')) this.remember(editor.state) })
    this.redraw()
  }
  destroy() { clearTimeout(this.timer); this.ytext.unobserve(this.observer); this.kinds.unobserve(this.kindsObserver); this.undo.destroy(); this.editor = null }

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
    doc.transact(() => {
      for (const [update, origin] of held) Y.applyUpdate(doc, update, origin)
      this.copies.settle(held[0][1])
    }, held[0][1])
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
    // Nobody writes because of a row. Tiptap would: it makes links, and if somebody deletes everything while
    // it is all selected here, it makes the empty line that is left a plain one.
    this.editor.view.dispatch(tr.setMeta('row', true).setMeta('addToHistory', false).setMeta('preventAutolink', true).setMeta('preventClearDocument', true))
  }

  /** A line's attributes. */
  #attrs(id) { return Object.fromEntries(Object.keys(LINE).map((key) => { const value = this.kinds.get(`${id}:${key}`); return [key, value === undefined ? LINE[key] : valid[key](value)] })) }
  #applyKinds(keys) {
    const { state } = this.editor
    const changed = new Set([...keys].map((key) => key.split(':')[0]))
    const { tr } = state
    state.doc.forEach((line, pos, n) => { if (changed.has(this.ends[n])) setLine(tr, pos, this.#attrs(this.ends[n])) })
    this.#dispatch(tr, state)
  }

  #apply(delta, formatting) {
    const { state } = this.editor
    const { tr, schema } = state
    const { line: type } = schema.nodes
    // A change that reaches the end gets an empty line behind it to work against. It stays if Yjs has no
    // last newline: a new description, or people deleted different ones.
    const size = state.doc.content.size - state.doc.childCount - (this.open ? 1 : 0)
    const reached = delta.reduce((n, op) => n + (op.retain ?? op.delete ?? 0), 0)
    const spare = this.open || (reached >= size && delta.length > 0)
    if (spare && !this.open) tr.insert(tr.doc.content.size, type.create())

    let i = 0
    for (let n = 0; n < delta.length; n++) {
      const { retain, delete: remove } = delta[n]
      if (remove) {
        const [from, to] = [lineAt(tr.doc, i), lineAt(tr.doc, i + remove)]
        this.ends.splice(from.i, to.i - from.i)
        if (from.i !== to.i && from.start === i && to.start === i + remove) tr.delete(from.linePos, to.linePos)
        else {
          tr.step(new ReplaceStep(from.pos, to.pos, Slice.empty))
          if (from.i !== to.i) setLine(tr, from.linePos, to.line.attrs) // the newline that is left is the last one
        }
      } else if (retain) {
        i += retain
      } else {
        // All that is inserted here, in one step.
        const at = lineAt(tr.doc, i)
        const [lines, ids] = [[], []]
        let [run, length] = [[], 0]
        for (; delta[n]?.insert !== undefined; n++) {
          const { insert, attributes: marks } = delta[n]
          length += typeof insert === 'string' ? insert.length : 1
          if (!isLineEnd(insert)) run.push(nodeOf(schema, insert, marks))
          else { lines.push(type.create(this.#attrs(insert.l), Fragment.from(run))); ids.push(insert.l); run = [] }
        }
        n--
        this.ends = [...this.ends.slice(0, at.i), ...ids, ...this.ends.slice(at.i)] // splice(...) fails for very many
        const rest = Fragment.from(run)
        if (!lines.length) tr.step(new ReplaceStep(at.pos, at.pos, new Slice(rest, 0, 0)))
        else if (at.start === i && !run.length) tr.insert(at.linePos, lines) // whole lines
        else {
          tr.step(new ReplaceStep(at.pos, at.pos, new Slice(Fragment.from([...lines, type.create(at.line.attrs, rest)]), 1, 1)))
          setLine(tr, at.linePos, lines[0].attrs)
        }
        i += length
      }
    }
    if (spare) {
      const last = tr.doc.lastChild
      this.open = last.content.size > 0 || tr.doc.childCount === 1
      if (!this.open) tr.delete(tr.doc.content.size - last.nodeSize, tr.doc.content.size)
    }
    if (formatting) this.#marks(tr)
    this.#dispatch(tr, state)
  }
  /**
   * Yjs keeps bold as a mark where it begins and one where it ends. If one of them goes, words far from
   * the change can become bold or lose it, and Yjs's delta does not always say so.
   */
  #marks(tr) {
    const { doc } = this.drawn()
    let pos = 0
    for (let i = 0; i < doc.childCount; i++) {
      const [want, have] = [doc.child(i), tr.doc.child(i)]
      if (!want.content.eq(have.content)) {
        tr.removeMark(pos + 1, pos + 1 + have.content.size)
        want.forEach((node, offset) => { for (const mark of node.marks) tr.addMark(pos + 1 + offset, pos + 1 + offset + node.nodeSize, mark) })
      }
      pos += have.nodeSize
    }
  }

  /** The document as Yjs has it. */
  drawn() {
    const { schema } = this.editor
    const [lines, ends] = [[], []]
    let run = []
    const end = (id) => { lines.push(schema.nodes.line.create(this.#attrs(id), Fragment.from(run))); run = [] }
    for (const { insert, attributes } of this.ytext.toDelta())
      if (!isLineEnd(insert)) run.push(nodeOf(schema, insert, attributes))
      else { end(insert.l); ends.push(insert.l) }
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

  /**
   * Undo or redo of this person's last step. Yjs does the text; see copies.mjs for what is added. Line
   * attributes are done here: one goes back only if this person's change is still the one that counts.
   */
  step(what) {
    const { undo, ytext: { doc } } = this
    const [stack, flag] = what === 'undo' ? ['undoStack', 'undoing'] : ['redoStack', 'redoing']
    while (undo[stack].length) {
      const step = undo[stack].at(-1)
      const rest = undo[stack].slice(0, -1)
      this.copies.prepare(step)
      this.remember(this.editor.state)
      const kinds = []
      let done
      try {
        doc.transact((tr) => {
          const since = Y.getState(doc.store, doc.clientID)
          undo[stack] = [step] // only this one: Yjs goes on to the next if one changes nothing in the text
          done = undo[what]() !== null
          undo[stack] = rest
          this.copies.record(tr, step, since)
          for (const { key, from, to } of step.meta.get('kinds') ?? []) {
            const item = this.kinds._map.get(key)
            if (this.kinds.get(key) !== to || item.id.client !== doc.clientID) continue
            this.kinds.set(key, from)
            kinds.push({ key, from: to, to: from })
          }
          undo[flag] = true // Yjs files the transaction when it ends, as something to redo or to undo
        }, undo)
      } finally { undo[flag] = false }
      if (kinds.length) undo[what === 'undo' ? 'redoStack' : 'undoStack'].at(-1).meta.set('kinds', kinds)
      if (done || kinds.length) return this.#restore(step.meta.get('selection'))
    }
  }

  write(transactions) {
    const own = transactions.filter((tr) => tr.docChanged && !tr.getMeta('row'))
    if (!own.length) return
    // One composition is one step of undo, however long it takes, with the text it ends in.
    const composing = Boolean(this.editor.view.composing || this.timer)
    this.undo.captureTimeout = composing && this.composedBefore ? Infinity : 500
    this.composedBefore = composing
    if (own.some((tr) => tr.getMeta('paste') || tr.getMeta('ownStep'))) this.undo.stopCapturing()
    this.broken = false
    this.changed = []
    let formatting
    this.ytext.doc.transact((tr) => {
      if (this.open) { this.#newline(this.ytext.length, this.ends.length); this.open = false }
      for (const tr of own) tr.steps.forEach((step, i) => this.#writeStep(step, tr.docs[i], tr.docs[i + 1] ?? tr.doc))
      formatting = touchesFormatting(tr)
    }, this)
    if (this.changed.length) {
      const { meta } = this.undo.undoStack.at(-1)
      const kinds = new Map((meta.get('kinds') ?? []).map((change) => [change.key, change]))
      for (const { key, from, to } of this.changed) kinds.set(key, { key, from: kinds.has(key) ? kinds.get(key).from : from, to })
      meta.set('kinds', [...kinds.values()])
    }
    if (this.broken) this.redraw()
    else if (formatting) { const { state } = this.editor; const { tr } = state; this.#marks(tr); this.#dispatch(tr, state) }
  }

  #newline(index, line, attrs = {}) {
    const { doc } = this.ytext
    const id = `${doc.clientID.toString(36)}.${Y.getState(doc.store, doc.clientID).toString(36)}`
    this.ytext.insertEmbed(index, { l: id })
    for (const [key, value] of Object.entries(attrs)) this.kinds.set(`${id}:${key}`, value)
    this.ends.splice(line, 0, id)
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
        if (chars[i].object !== undefined) { ytext.insertEmbed(base + at + i, chars[i].object, { ...chars[i].attrs }); continue }
        for (; end < chars.length && chars[end].ch !== '\n' && chars[end].object === undefined && same(chars[end].attrs, chars[i].attrs); end++);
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
      const id = ch === '\n' && this.ends[line++]
      if (same(attrs, old[i].attrs)) return format()
      const change = Object.fromEntries([
        ...Object.keys(old[i].attrs).filter((key) => !(key in attrs)).map((key) => [key, null]),
        ...Object.entries(attrs).filter(([key, value]) => !same(value, old[i].attrs[key]))])
      if (id) {
        for (const [name, value] of Object.entries(change)) {
          const [key, to] = [`${id}:${name}`, value ?? LINE[name]]
          this.changed.push({ key, from: this.kinds.get(key) ?? LINE[name], to })
          this.kinds.set(key, to)
        }
        return format()
      }
      if (run?.to === i && same(run.change, change)) return void run.to++
      format()
      run = { from: i, to: i + 1, change }
    })
    format()
    // Also if something changed in a way that is not written here, such as the name in a mention.
    if (now.some((c, i) => c.broken || c.ch !== old[i].ch)) this.broken = true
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
      if (dispatch) queueMicrotask(() => this.options.binding.step(what))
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
