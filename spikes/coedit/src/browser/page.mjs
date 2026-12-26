// One person's page: the editor on a Y.Doc of its own. browser.mjs carries the rows between pages.
import { Editor } from '@tiptap/core'
import * as Y from 'yjs'
import { CoEditing, LineBinding } from '../binding.mjs'
import { keepFormatting } from '../copies.mjs'
import { lineExtensions } from '../lines.mjs'
import { mentionExtensions } from '../mentions.mjs'
import { mentionsIn, mentionsOf, placed, shown } from '../objects.mjs'

const toText = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s) }
const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const errors = []
addEventListener('error', (e) => errors.push(e.error?.stack ?? e.message))

window.start = ({ rows = [], id, hold = true, timed = false } = {}) => {
  const doc = new Y.Doc()
  if (id) doc.clientID = id
  keepFormatting(doc.getText('lines'))
  for (const row of rows) Y.applyUpdate(doc, toBytes(row), 'row')
  let out = []
  doc.on('update', (update, origin) => { if (origin !== 'row') out.push(update) })
  const binding = new LineBinding(doc.getText('lines'))
  if (!hold) binding.hold = false
  const spent = { write: [], receive: [] }
  if (timed) {
    const write = binding.write.bind(binding)
    binding.write = (trs) => { const t = performance.now(); write(trs); if (trs.some((tr) => tr.docChanged && !tr.getMeta('row'))) spent.write.push(performance.now() - t) }
  }
  const people = [{ id: 'id-Ann', name: 'Ann' }, { id: 'id-Bob', name: 'Bob Baker' }, { id: 'id-Anne', name: 'Änne Öst' }]
  const editor = new Editor({ element: document.getElementById('editor'), extensions: [...lineExtensions, ...mentionExtensions(() => people), CoEditing.configure({ binding })] })
  const app = {
    Y, doc, editor, binding, errors, spent, people,
    /** A word like @Ann in the text is a mention. */
    seed: (lines) => editor.commands.setContent({ type: 'doc', content: lines.map(({ text, ...attrs }) => ({ type: 'line', attrs,
      content: text.split(/(@\w+)/).filter(Boolean).map((part) => (part[0] === '@' ? { type: 'mention', attrs: { id: `id-${part.slice(1)}`, label: part.slice(1) } } : { type: 'text', text: part })) })) }),
    /** The names in the open list, the chosen one with a star. Null if it is closed. */
    list: () => { const el = document.querySelector('ul.mentions'); return el && !el.hidden ? [...el.children].map((li) => li.textContent + (li.getAttribute('aria-selected') === 'true' ? '*' : '')) : null },
    mentioned: () => mentionsOf(binding.ytext),
    mentionedIn: (row) => mentionsIn(toBytes(row)),
    /**
     * What was written since the last time, as one row, or null. Not in the middle of a composition: nobody
     * else needs to see "nihao" become 你好, or could delete it and bring it back with undo.
     */
    take() { if (binding.waiting) return null; const row = out.length ? toText(Y.mergeUpdates(out)) : null; out = []; return row },
    receive(row) { const t = performance.now(); binding.receive(toBytes(row), 'row'); if (timed) document.body.offsetHeight; spent.receive.push(performance.now() - t) },
    lines: () => editor.state.doc.content.content.map((l) => ({ ...l.attrs, text: placed(l).text })),
    texts: () => editor.state.doc.content.content.map((l) => placed(l).text),
    /** kind|indent|text with marks, one per line; a mention as [@Ann] */
    shape: () => editor.state.doc.content.content.map((l) => `${l.attrs.kind}${l.attrs.indent || ''}${l.attrs.checked ? '!' : ''}|${l.content.content.map((n) => (n.marks.length ? `<${n.marks.map((m) => m.type.name + (m.attrs.href ? `=${m.attrs.href}` : '')).sort().join('+')}:${n.isText ? n.text : `[${shown(n)}]`}>` : n.isText ? n.text : `[${shown(n)}]`)).join('')}`),
    json: () => JSON.stringify(editor.getJSON()),
    /** Where the editor, Yjs and the page itself disagree. */
    problems() {
      const bad = [...errors]
      const { doc: drawn, ends } = binding.drawn()
      if (!drawn.eq(editor.state.doc)) bad.push(`editor and Yjs differ: ${JSON.stringify(drawn.toJSON())} / ${app.json()}`)
      if (ends.length !== binding.ends.length || ends.some((e, i) => e !== binding.ends[i])) bad.push('the list of line ends is wrong')
      const shown = [...document.querySelectorAll('#editor p')].map((p) => p.textContent)
      if (JSON.stringify(shown) !== JSON.stringify(app.texts())) bad.push(`the page shows ${JSON.stringify(shown)}, the editor has ${JSON.stringify(app.texts())}`)
      return bad
    },
    find(word, end = false) {
      let at
      editor.state.doc.descendants((node, pos) => { if (at === undefined && node.isTextblock) { const { text, from, to } = placed(node); const i = text.indexOf(word); if (i >= 0) at = pos + 1 + (end ? to[i + word.length - 1] : from[i]) } })
      if (at === undefined) throw new Error(`no "${word}" in ${JSON.stringify(app.texts())}`)
      return at
    },
    /** Selects from before one word to after another; backwards on request. Or a cursor behind `from`. */
    select(from, to = from, back = false) {
      const [a, b] = [app.find(from), app.find(to, true)]
      editor.commands.setTextSelection(back ? { from: b, to: a } : { from: a, to: b })
      if (back) { const { state, view } = editor; const S = state.selection.constructor; view.dispatch(state.tr.setSelection(S.create(state.doc, b, a))) }
      editor.view.focus()
    },
    /** From one position to another, each moved into a line if it is between two. */
    pick(from, to) {
      const { state, view } = editor
      const S = state.selection.constructor
      const near = (pos) => (state.doc.resolve(pos).depth ? pos : pos === state.doc.content.size ? pos - 1 : pos + 1)
      view.dispatch(state.tr.setSelection(S.create(state.doc, near(from), near(to)))); view.focus()
    },
    caret(word, end = true) { editor.commands.setTextSelection(app.find(word, end)); editor.view.focus() },
    /** The selection as text around it, from the editor and from the browser. */
    where() {
      const { anchor, head, from, to } = editor.state.selection
      const all = (a, b) => editor.state.doc.textBetween(a, b, '\n', shown)
      const dom = getSelection()
      const at = dom.rangeCount && document.getElementById('editor').contains(dom.anchorNode)
        ? [editor.view.posAtDOM(dom.anchorNode, dom.anchorOffset), editor.view.posAtDOM(dom.focusNode, dom.focusOffset)] : null
      return { before: all(0, from).slice(-12), inside: all(from, to), after: all(to, editor.state.doc.content.size).slice(0, 12), backwards: head < anchor,
        browserAgrees: at !== null && at[0] === anchor && at[1] === head }
    },
    paste(data) {
      const clipboardData = new DataTransfer()
      for (const [type, value] of Object.entries(data)) clipboardData.setData(type, value)
      editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    },
    copy() {
      const clipboardData = new DataTransfer()
      editor.view.dom.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }))
      return { 'text/html': clipboardData.getData('text/html'), 'text/plain': clipboardData.getData('text/plain') }
    },
  }
  window.app = app
}
