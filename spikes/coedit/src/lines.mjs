// The editor's side of the flat layout: the line, its keys, its checkbox, and paste.
import { Node } from '@tiptap/core'
import { Fragment, Slice } from '@tiptap/pm/model'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import Code from '@tiptap/extension-code'
import { KINDS, LINE, MAX_INDENT } from './binding.mjs'

/** Spaces at the start of a code line. An object is not one. */
const spacesOf = (line, end = line.content.size) => line.textBetween(0, end, '', '\ufffc').match(/^\s*/)[0]

/** The lines the selection touches: [node, position]. */
export function selected(state) {
  const { doc, selection: { $from, $to } } = state
  const out = []
  doc.nodesBetween($from.pos, $to.pos, (node, pos) => { if (node.type.name === 'line') out.push([node, pos]); return false })
  return out
}
const inCode = (state) => state.selection.$from.parent.attrs.kind === 'code'

const Line = Node.create({
  name: 'line',
  group: 'block',
  content: 'inline*',
  defining: true,
  selectable: false,
  priority: 900,
  addAttributes: () => ({
    kind: { default: LINE.kind, parseHTML: (el) => (KINDS.includes(el.dataset.kind) ? el.dataset.kind : LINE.kind), renderHTML: (a) => ({ 'data-kind': a.kind }) },
    indent: { default: LINE.indent, parseHTML: (el) => Math.min(Number(el.dataset.indent) || 0, MAX_INDENT), renderHTML: (a) => ({ 'data-indent': a.indent }) },
    checked: { default: LINE.checked, parseHTML: (el) => el.dataset.checked === 'true', renderHTML: (a) => ({ 'data-checked': a.checked }) },
  }),
  parseHTML: () => [{ tag: 'p[data-kind=code]', preserveWhitespace: 'full' }, { tag: 'p' }],
  renderHTML: ({ HTMLAttributes }) => ['p', HTMLAttributes, 0],

  addNodeView() {
    return ({ node, view, getPos }) => {
      const [dom, contentDOM] = [document.createElement('div'), document.createElement('p')]
      dom.append(contentDOM)
      let box
      const show = ({ attrs }) => {
        for (const key of Object.keys(LINE)) dom.dataset[key] = attrs[key]
        if (attrs.kind !== 'check') { box?.remove(); box = null; return }
        if (!box) {
          box = Object.assign(document.createElement('input'), { type: 'checkbox', contentEditable: 'false' })
          box.addEventListener('mousedown', (event) => event.preventDefault()) // the cursor stays in the text
          box.addEventListener('change', () => view.dispatch(view.state.tr.setNodeAttribute(getPos(), 'checked', box.checked)))
          dom.prepend(box)
        }
        box.checked = attrs.checked
      }
      show(node)
      return {
        dom, contentDOM,
        update: (next) => { if (next.type !== node.type) return false; show(next); return true },
        stopEvent: (event) => event.target === box,
        ignoreMutation: (m) => m.type !== 'selection' && !contentDOM.contains(m.target),
      }
    }
  },

  addCommands: () => ({
    /** Enter. */
    splitLine: () => ({ state, tr, dispatch }) => {
      if (!(state.selection instanceof TextSelection)) return false
      if (!dispatch) return true
      if (!state.selection.empty) tr.delete(state.selection.from, state.selection.to) // exactly; deleteSelection can take the line with it
      const { $from } = tr.selection
      const { parent, parentOffset, pos } = $from
      const { attrs } = parent
      if (state.selection.empty && !parent.content.size && attrs.kind !== 'text') { // out of the list, or of the code
        if (attrs.indent && attrs.kind !== 'code') tr.setNodeAttribute($from.before(), 'indent', attrs.indent - 1)
        else tr.setNodeAttribute($from.before(), 'kind', 'text').setNodeAttribute($from.before(), 'checked', false)
      } else {
        const next = { ...attrs, checked: false, kind: attrs.kind === 'heading' ? 'text' : attrs.kind }
        // At the start, the line keeps what it is and an empty one comes above it.
        if (!parentOffset && parent.content.size) tr.insert($from.before(), parent.type.create(next))
        else {
          const spaces = attrs.kind === 'code' ? spacesOf(parent, parentOffset) : ''
          tr.split(pos, 1, [{ type: parent.type, attrs: next }])
          if (spaces) tr.insertText(spaces, pos + 2)
          tr.setSelection(TextSelection.create(tr.doc, pos + 2 + spaces.length))
        }
      }
      const marks = state.storedMarks ?? $from.marks()
      if (attrs.kind !== 'code' && marks.length) tr.setStoredMarks(marks.filter((m) => m.type.name !== 'link'))
      tr.scrollIntoView()
      return true
    },
    /** Backspace at the start of a line: first it loses its kind, then its indent, then it joins the one before. */
    joinLine: () => ({ state, tr, dispatch }) => {
      const { $cursor } = state.selection
      if (!$cursor || $cursor.parentOffset) return false
      const { attrs } = $cursor.parent
      const pos = $cursor.before()
      const before = state.doc.resolve(pos).nodeBefore
      if (dispatch) {
        if (attrs.kind !== 'text' && !(attrs.kind === 'code' && before?.attrs.kind === 'code')) tr.setNodeAttribute(pos, 'kind', 'text').setNodeAttribute(pos, 'checked', false)
        else if (attrs.indent && attrs.kind !== 'code') tr.setNodeAttribute(pos, 'indent', attrs.indent - 1)
        else if (!before) return true
        else if (!before.content.size) tr.delete(pos - before.nodeSize, pos)
        else tr.join(pos)
        tr.scrollIntoView()
      }
      return true
    },
    indentLines: (by) => ({ state, tr, dispatch }) => {
      if (!dispatch) return true
      for (const [line, pos] of selected(state).reverse())
        if (line.attrs.kind !== 'code') tr.setNodeAttribute(pos, 'indent', Math.min(Math.max(line.attrs.indent + by, 0), MAX_INDENT))
        else if (by > 0) tr.insertText('  ', state.selection.empty ? state.selection.from : pos + 1)
        else tr.delete(pos + 1, pos + 1 + spacesOf(line).match(/^ {0,2}/)[0].length)
      return true
    },
    /** Makes the selected lines this kind, or plain text if they all are. */
    toggleKind: (kind) => ({ state, tr, dispatch }) => {
      const lines = selected(state)
      const to = lines.every(([{ attrs }]) => attrs.kind === kind) ? 'text' : kind
      if (dispatch) for (const [, pos] of lines) {
        tr.setNodeAttribute(pos, 'kind', to)
        if (to !== 'check') tr.setNodeAttribute(pos, 'checked', false)
      }
      return true
    },
  }),
  addKeyboardShortcuts() {
    const run = (name, ...args) => () => this.editor.commands[name](...args)
    return { Enter: run('splitLine'), 'Shift-Enter': run('splitLine'), Backspace: run('joinLine'), Tab: run('indentLines', 1), 'Shift-Tab': run('indentLines', -1) }
  },

  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        // Letters in code: no "**" that becomes bold.
        handleTextInput(view, from, to, text, insert) {
          if (!inCode(view.state)) return false
          view.dispatch(insert())
          return true
        },
        transformPastedHTML: flatten,
        clipboardTextParser: (text, $context) => plainLines(text, $context.doc.type.schema, $context.node(1)?.attrs),
        handlePaste(view, event) {
          const text = event.clipboardData?.getData('text/plain')
          if (!inCode(view.state) || !text) return false
          view.dispatch(view.state.tr.replaceSelection(plainLines(text, view.state.schema, { ...LINE, kind: 'code' })).setMeta('paste', true).scrollIntoView())
          return true
        },
      },
      // Code has no bold or links, whichever way they came. Only after this person's own edits.
      appendTransaction(transactions, _, state) {
        if (!transactions.some((tr) => tr.docChanged && !tr.getMeta('row')) || transactions.some((tr) => tr.getMeta('row'))) return null
        const { tr } = state
        state.doc.forEach((line, pos) => {
          if (line.attrs.kind === 'code') line.forEach((node, offset) => { if (node.marks.length) tr.removeMark(pos + 1 + offset, pos + 1 + offset + node.nodeSize) })
        })
        return tr.docChanged ? tr : null
      },
    })]
  },
})

const plainLines = (text, schema, attrs = LINE) => new Slice(Fragment.from(text.replace(/\r\n?/g, '\n').split('\n').map((line) =>
  schema.nodes.line.create({ ...attrs, checked: false }, line ? schema.text(line) : null))), 1, 1)

// --- rich text from elsewhere ---------------------------------------------------
const BLOCK = /^(P|DIV|H[1-6]|LI|UL|OL|DL|DT|DD|PRE|BLOCKQUOTE|TABLE|THEAD|TBODY|TFOOT|TR|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|FIGURE|FIGCAPTION|DETAILS|SUMMARY|BODY|HR)$/
const SKIP = /^(SCRIPT|STYLE|HEAD|TITLE|META|LINK|TEMPLATE|NOSCRIPT|SVG|BUTTON)$/i
const isList = (el) => /^(UL|OL)$/.test(el?.nodeName)

/** Any HTML as a list of lines, each a <p> with the kind, indent and tick as data attributes. */
export function flatten(html) {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  if (body.querySelector('p[data-kind][data-pm-slice]')) return html // copied from this editor
  const out = document.createElement('div')
  let line
  const end = () => { line = null }
  const start = (attrs) => {
    line = out.appendChild(document.createElement('p'))
    for (const [key, value] of Object.entries({ ...LINE, ...attrs })) line.dataset[key] = value
  }
  const text = (value, node, ctx) => {
    if (!line) start(ctx.attrs)
    let el = document.createTextNode(value)
    for (let up = node.parentNode; up && up !== body; up = up.parentNode)
      if (!BLOCK.test(up.nodeName) && !/^T[DH]$/.test(up.nodeName) && ctx.attrs.kind !== 'code') { const wrap = up.cloneNode(false); wrap.append(el); el = wrap }
    line.append(el)
  }
  const walk = (node, ctx) => {
    if (node.nodeType === 3) {
      if (ctx.attrs.kind === 'code') return node.data.replace(/\r\n?/g, '\n').split('\n').forEach((part, i) => {
        if (i) { if (!line) start(ctx.attrs); end(); ctx.owed = true }
        if (part) { ctx.owed = false; text(part, node, ctx) }
      })
      if (line || node.data.trim()) text(node.data, node, ctx)
      return
    }
    if (node.nodeType !== 1 || SKIP.test(node.nodeName)) return
    if (node.nodeName === 'BR') {
      if (node.className === 'Apple-interchange-newline') return // the browser's mark for the end of what was copied
      // The last <br> of a block only gives it height.
      if (!line) start(ctx.attrs)
      end()
      return
    }
    const block = BLOCK.test(node.nodeName)
    let { attrs } = ctx
    if (block) end()
    if (isList(node)) attrs = { ...attrs, indent: Math.min((ctx.lists ?? 0), MAX_INDENT) }
    else if (node.nodeName === 'LI') {
      const box = node.querySelector(':scope > input[type=checkbox], :scope > label input[type=checkbox], :scope > p > input[type=checkbox]')
      const role = node.getAttribute('role') === 'checkbox'
      const check = box || role || node.dataset.checked !== undefined
      attrs = { ...attrs, kind: check ? 'check' : node.parentNode.nodeName === 'OL' ? 'number' : 'bullet',
        checked: Boolean(box?.hasAttribute('checked') || node.getAttribute('aria-checked') === 'true' || node.dataset.checked === 'true') }
    } else if (/^H[1-6]$/.test(node.nodeName)) attrs = { ...attrs, kind: attrs.kind === 'text' ? 'heading' : attrs.kind }
    else if (node.nodeName === 'PRE') attrs = { ...LINE, kind: 'code' }
    const inner = { attrs, lists: (ctx.lists ?? 0) + (isList(node) ? 1 : 0) }
    const had = out.childElementCount
    for (const child of node.childNodes) {
      walk(child, inner)
      // Only the first line of an item has the bullet; what follows in it is text below.
      if (node.nodeName === 'LI' && out.childElementCount > had && !line) inner.attrs = { ...attrs, kind: 'text', checked: false }
    }
    if (/^T[DH]$/.test(node.nodeName) && node.nextElementSibling) text(' ', node, ctx)
    if (node.nodeName === 'P' && out.childElementCount === had && !isList(node.parentNode)) start(attrs) // an empty paragraph
    if (block) end()
  }
  for (const child of body.childNodes) walk(child, { attrs: LINE })
  return out.innerHTML
}

const off = Object.fromEntries(['undoRedo', 'document', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'listKeymap',
  'blockquote', 'codeBlock', 'horizontalRule', 'hardBreak', 'trailingNode', 'code'].map((name) => [name, false]))
export const lineExtensions = [
  StarterKit.configure({ ...off, link: { openOnClick: false } }),
  // Two people can make the same word code and bold, so the two must go together.
  Code.extend({ excludes: '' }),
  Node.create({ name: 'doc', topNode: true, content: 'line+' }),
  Line,
]
