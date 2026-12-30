import { KINDS, LINE, MAX_INDENT, type LineAttributes, type LineKind } from '@graphbrain/description'
import { InputRule, Node } from '@tiptap/core'
import { Plugin, TextSelection, type EditorState } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorView, NodeView } from '@tiptap/pm/view'
import { META } from './binding'
import { copiedText, Copier } from './copy'
import type { Person } from './mentions'
import { numbersOf } from './numbers'
import { flatten, plainLines } from './paste'

// The line: how it is drawn, its keys and its checkbox. A document is a list of lines, and everything that
// other editors have nodes for (lists, headings, code) is an attribute of one.

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    line: {
      /** Enter. */
      splitLine: () => ReturnType
      /** Backspace at the start of a line: first it loses its kind, then its indent, then it joins the one before. */
      joinLine: () => ReturnType
      indentLines: (by: 1 | -1) => ReturnType
      /** Makes the selected lines this kind, or plain text if they all are. */
      toggleKind: (kind: LineKind) => ReturnType
    }
  }
}

const attrsOf = (line: PMNode) => line.attrs as LineAttributes
/** Spaces at the start of a code line. An object is not one. */
const spacesOf = (line: PMNode, end = line.content.size) => line.textBetween(0, end, '', '\ufffc').match(/^\s*/)![0]

/** The lines the selection touches. */
export function selectedLines({ doc, selection: { $from, $to } }: EditorState): [line: PMNode, pos: number][] {
  const out: [PMNode, number][] = []
  doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
    if (node.type.name === 'line') out.push([node, pos])
    return false
  })
  return out
}
const inCode = (state: EditorState) => state.selection.$from.parent.attrs.kind === 'code'

function lineView(node: PMNode, view: EditorView, getPos: () => number | undefined): NodeView {
  const dom = document.createElement('div')
  const contentDOM = document.createElement('p')
  dom.append(contentDOM)
  let box: HTMLInputElement | null = null
  const show = (line: PMNode) => {
    const { kind, indent, checked } = attrsOf(line)
    Object.assign(dom.dataset, { kind, indent, checked })
    if (kind === 'heading') {
      contentDOM.setAttribute('role', 'heading')
      contentDOM.setAttribute('aria-level', '3')
    } else {
      contentDOM.removeAttribute('role')
      contentDOM.removeAttribute('aria-level')
    }
    if (kind !== 'check') {
      box?.remove()
      box = null
      return
    }
    if (!box) {
      box = document.createElement('input')
      box.type = 'checkbox'
      box.contentEditable = 'false'
      box.disabled = !view.editable
      box.setAttribute('aria-label', 'Done')
      box.addEventListener('mousedown', (event) => event.preventDefault()) // the cursor stays in the text
      box.addEventListener('change', (event) => {
        const pos = getPos()
        if (pos !== undefined)
          view.dispatch(view.state.tr.setNodeAttribute(pos, 'checked', (event.target as HTMLInputElement).checked))
      })
      dom.prepend(box)
    }
    box.checked = checked
  }
  show(node)
  return {
    dom,
    contentDOM,
    update(next) {
      if (next.type !== node.type) return false
      show(next)
      return true
    },
    stopEvent: (event) => event.target === box,
    ignoreMutation: (mutation) => mutation.type !== 'selection' && !contentDOM.contains(mutation.target),
  }
}

/** What a line's own view cannot know: its number, and whether the person may tick. */
function drawNumbers(view: EditorView) {
  const numbers = numbersOf(view.state.doc.content.content.map(attrsOf))
  let n = 0
  for (let el = view.dom.firstElementChild; el; el = el.nextElementSibling) {
    if (!(el instanceof HTMLElement) || !el.dataset.kind) continue
    const number = numbers[n++]
    if (number == null) delete el.dataset.number
    else if (el.dataset.number !== String(number)) el.dataset.number = String(number)
  }
}
function drawAround(view: EditorView) {
  let editable = view.editable
  drawNumbers(view)
  return {
    update(_: EditorView, before: EditorState) {
      if (before.doc !== view.state.doc) drawNumbers(view)
      if (editable === view.editable) return
      editable = view.editable
      for (const box of view.dom.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) box.disabled = !editable
    },
  }
}

/** "- " or "1. " at the start of a plain line makes it a list. Backspace right after it gives the characters back. */
const listRule = (find: RegExp, kind: LineKind) =>
  new InputRule({
    find,
    handler({ state, range }) {
      const { $from } = state.selection
      if ($from.parent.attrs.kind !== 'text') return null
      state.tr.delete(range.from, range.to).setNodeAttribute($from.before(), 'kind', kind).setMeta(META.ownStep, true)
    },
  })

/** Tab indents, so there is another way out for people without a mouse: Escape, then Tab. */
type Storage = { leaving: boolean }

export const Line = Node.create<{ people: () => Person[] }, Storage>({
  name: 'line',
  group: 'block',
  content: 'inline*',
  defining: true,
  selectable: false,
  priority: 900,

  addAttributes: () => ({
    kind: {
      default: LINE.kind,
      parseHTML: (el) => KINDS.find((kind) => kind === el.dataset.kind) ?? LINE.kind,
      renderHTML: ({ kind }) => ({ 'data-kind': kind }),
    },
    indent: {
      default: LINE.indent,
      parseHTML: (el) => Math.max(0, Math.min(Math.trunc(Number(el.dataset.indent)) || 0, MAX_INDENT)),
      renderHTML: ({ indent }) => ({ 'data-indent': indent }),
    },
    checked: {
      default: LINE.checked,
      parseHTML: (el) => el.dataset.checked === 'true',
      renderHTML: ({ checked }) => ({ 'data-checked': checked }),
    },
  }),
  parseHTML: () => [{ tag: 'p[data-kind=code]', preserveWhitespace: 'full' }, { tag: 'p' }],
  renderHTML: ({ HTMLAttributes }) => ['p', HTMLAttributes, 0],
  addOptions: () => ({ people: () => [] }),
  // Pasted HTML: the styles other editors use for bold and italic become the tags this schema parses. Tiptap
  // composes this into the view's own prop; a plugin prop of the same name would be shadowed by it.
  transformPastedHTML(html: string) {
    return flatten(html, this.options.people())
  },
  addStorage: () => ({ leaving: false }),
  addNodeView: () => (props) => lineView(props.node, props.view, props.getPos),

  addCommands: () => ({
    splitLine:
      () =>
      ({ state, tr, dispatch }) => {
        const { selection } = state
        if (!(selection instanceof TextSelection)) return false
        if (!dispatch) return true
        if (!selection.empty) tr.delete(selection.from, selection.to) // exactly; deleteSelection can take the line with it
        const { $from } = tr.selection
        const { parent, parentOffset, pos } = $from
        const attrs = attrsOf(parent)
        const start = $from.before()
        if (selection.empty && !parent.content.size && attrs.kind !== 'text') {
          // Out of the list, or of the code.
          if (attrs.indent && attrs.kind !== 'code') tr.setNodeAttribute(start, 'indent', attrs.indent - 1)
          else tr.setNodeAttribute(start, 'kind', 'text').setNodeAttribute(start, 'checked', false)
        } else {
          const next = { ...attrs, checked: false, kind: attrs.kind === 'heading' ? 'text' : attrs.kind }
          // At the start, the line keeps what it is and an empty one comes above it.
          if (!parentOffset && parent.content.size) tr.insert(start, parent.type.create(next))
          else {
            const spaces = attrs.kind === 'code' ? spacesOf(parent, parentOffset) : ''
            tr.split(pos, 1, [{ type: parent.type, attrs: next }])
            if (spaces) tr.insertText(spaces, pos + 2)
            tr.setSelection(TextSelection.create(tr.doc, pos + 2 + spaces.length))
          }
        }
        const marks = state.storedMarks ?? $from.marks()
        if (attrs.kind !== 'code' && marks.length) tr.setStoredMarks(marks.filter((mark) => mark.type.name !== 'link'))
        tr.scrollIntoView()
        return true
      },
    joinLine:
      () =>
      ({ state, tr, dispatch }) => {
        const { $cursor } = state.selection as TextSelection
        if (!$cursor || $cursor.parentOffset) return false
        if (!dispatch) return true
        const { kind, indent } = attrsOf($cursor.parent)
        const pos = $cursor.before()
        const before = state.doc.resolve(pos).nodeBefore
        const joinsCode = kind === 'code' && before?.attrs.kind === 'code'
        if (kind !== 'text' && !joinsCode)
          tr.setNodeAttribute(pos, 'kind', 'text').setNodeAttribute(pos, 'checked', false)
        else if (indent && kind !== 'code') tr.setNodeAttribute(pos, 'indent', indent - 1)
        else if (!before) return true
        else if (!before.content.size) tr.delete(pos - before.nodeSize, pos)
        else tr.join(pos)
        tr.scrollIntoView()
        return true
      },
    indentLines:
      (by) =>
      ({ state, tr, dispatch }) => {
        if (!dispatch) return true
        for (const [line, pos] of selectedLines(state).reverse()) {
          const { kind, indent } = attrsOf(line)
          if (kind !== 'code') tr.setNodeAttribute(pos, 'indent', Math.min(Math.max(indent + by, 0), MAX_INDENT))
          else if (by > 0) tr.insertText('  ', state.selection.empty ? state.selection.from : pos + 1)
          else tr.delete(pos + 1, pos + 1 + spacesOf(line).match(/^ {0,2}/)![0].length)
        }
        return true
      },
    toggleKind:
      (kind) =>
      ({ state, tr, dispatch }) => {
        if (!dispatch) return true
        const lines = selectedLines(state)
        const to = lines.every(([line]) => line.attrs.kind === kind) ? 'text' : kind
        for (const [, pos] of lines) {
          tr.setNodeAttribute(pos, 'kind', to)
          if (to !== 'check') tr.setNodeAttribute(pos, 'checked', false)
        }
        return true
      },
  }),

  addKeyboardShortcuts() {
    const { editor, storage } = this
    // editor.commands holds the state of the moment it is read, so it is read for every key.
    return {
      Enter: () => editor.commands.splitLine(),
      'Shift-Enter': () => editor.commands.splitLine(),
      Backspace: () => editor.commands.undoInputRule() || editor.commands.joinLine(),
      Tab: () => !storage.leaving && editor.commands.indentLines(1),
      'Shift-Tab': () => !storage.leaving && editor.commands.indentLines(-1),
      // The first one is for leaving with Tab. The next is for what is around the editor, such as a panel.
      Escape: () => !storage.leaving && (storage.leaving = true),
    }
  },

  addInputRules: () => [listRule(/^-\s$/, 'bullet'), listRule(/^1\.\s$/, 'number')],

  addProseMirrorPlugins() {
    const { schema } = this.editor
    const { storage } = this
    return [
      new Plugin({
        view: drawAround,
        props: {
          handleDOMEvents: {
            keydown(_, { key }) {
              if (!['Escape', 'Tab', 'Shift'].includes(key)) storage.leaving = false
              return false
            },
            blur() {
              storage.leaving = false
              return false
            },
            beforeinput(view, event) {
              const { data, inputType } = event
              // ProseMirror leaves every key to the browser while the person composes. Of a line that the browser
              // split, it would lose the second half.
              if (view.composing && (inputType === 'insertParagraph' || inputType === 'insertLineBreak')) {
                event.preventDefault()
                const enter = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 })
                view.someProp('handleKeyDown', (handle) => handle(view, enter))
                return true
              }
              // Text over several lines that came without a key: an emoji, dictation. ProseMirror only does the
              // keys itself. The browser would join the lines on the page, and can lose the text doing so.
              const { $from, $to, from, to } = view.state.selection
              if (inputType !== 'insertText' || !data || view.composing || $from.sameParent($to)) return false
              event.preventDefault()
              const insert = () => view.state.tr.insertText(data).scrollIntoView()
              if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, data, insert)))
                view.dispatch(insert())
              return true
            },
          },
          // Letters in code: no "**" that becomes bold.
          handleTextInput(view, _from, _to, _text, insert) {
            if (!inCode(view.state)) return false
            view.dispatch(insert())
            return true
          },
          clipboardSerializer: new Copier(schema),
          clipboardTextSerializer: copiedText,
          clipboardTextParser: (text, $context) =>
            plainLines(text, $context.doc.type.schema, $context.node(1)?.attrs as LineAttributes | undefined),
          handlePaste(view, event) {
            const text = event.clipboardData?.getData('text/plain')
            if (!inCode(view.state) || !text) return false
            const lines = plainLines(text, view.state.schema, { ...LINE, kind: 'code' })
            view.dispatch(view.state.tr.replaceSelection(lines).setMeta('paste', true).scrollIntoView())
            return true
          },
        },
        // Code has no bold or links, whichever way they came. Only after this person's own edits.
        appendTransaction(transactions, _, state) {
          if (transactions.some((tr) => tr.getMeta(META.row)) || !transactions.some((tr) => tr.docChanged)) return null
          const { tr } = state
          state.doc.forEach((line, pos) => {
            if (line.attrs.kind !== 'code') return
            line.forEach((node, offset) => {
              const from = pos + 1 + offset
              if (node.marks.length) tr.removeMark(from, from + node.nodeSize)
            })
          })
          return tr.docChanged ? tr : null
        },
      }),
    ]
  },
})
