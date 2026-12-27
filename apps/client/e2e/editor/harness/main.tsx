import {
  decodeRow,
  encodeRow,
  keepFormatting,
  LINE,
  mentionsIn,
  mentionsOf,
  textOf,
  type LineAttributes,
} from '@graphbrain/description'
import '@graphbrain/ui'
import { Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { LineBinding } from '../../../src/editor/binding'
import { DescriptionEditor } from '../../../src/editor/DescriptionEditor'
import '../../../src/editor/editor.css'
import { editorExtensions } from '../../../src/editor/extensions'
import { placed, shown } from '../../../src/editor/placed'

// One person's page: the editor on a document of its own. room.ts carries the rows between pages.

export type SeedLine = { text: string } & Partial<LineAttributes>
export type StartOptions = {
  rows?: string[]
  /** Yjs's id for this person, so that a random run can be repeated. */
  id?: number
  /** Measure how long the binding takes. */
  timed?: boolean
  /** With the toolbar, as the app shows it. */
  whole?: boolean
  maxWait?: number
}

const errors: string[] = []
addEventListener('error', (e) => errors.push(e.error?.stack ?? e.message))

function createApp({ rows = [], id, timed = false, whole = false, maxWait }: StartOptions = {}) {
  const doc = new Y.Doc()
  if (id) doc.clientID = id
  const text = keepFormatting(textOf(doc))
  for (const row of rows) Y.applyUpdate(doc, decodeRow(row), 'row')
  let out: Uint8Array[] = []
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'row') out.push(update)
  })
  const people = [
    { id: 'id-Ann', name: 'Ann' },
    { id: 'id-Bob', name: 'Bob Baker' },
    { id: 'id-Anne', name: 'Änne Öst' },
  ]
  const place = document.getElementById('editor')!
  let binding = new LineBinding(text, { maxWait })
  const spent = { write: [] as number[], receive: [] as number[] }
  if (timed) {
    const write = binding.write.bind(binding)
    binding.write = (trs) => {
      const t = performance.now()
      write(trs)
      if (trs.some((tr) => tr.docChanged && !tr.getMeta('row'))) spent.write.push(performance.now() - t)
    }
  }
  let editor: Editor
  if (whole) {
    const onBinding = (made: LineBinding) => void (binding = made)
    createRoot(place).render(
      <DescriptionEditor doc={doc} onBinding={onBinding} label="Description" people={people} editable />,
    )
  } else editor = new Editor({ element: place, extensions: editorExtensions({ binding, people: () => people }) })
  const lines = () => ed.editor.state.doc.content.content

  // `editor` is read when a test asks: the whole component makes its own, a little later.
  const ed = {
    Y,
    doc,
    text,
    errors,
    spent,
    people,
    /** Compositions that began. */
    starts: 0,
    get binding() {
      return binding
    },
    get editor(): Editor {
      return editor ?? (document.querySelector('.ProseMirror') as HTMLElement & { editor: Editor }).editor
    },
    /** A word like @Ann in the text is a mention. */
    seed: (seed: SeedLine[]) =>
      ed.editor.commands.setContent({
        type: 'doc',
        content: seed.map(({ text, ...attrs }) => ({
          type: 'line',
          attrs: { ...LINE, ...attrs },
          content: text
            .split(/(@\w+)/)
            .filter(Boolean)
            .map((part) =>
              part.startsWith('@')
                ? { type: 'mention', attrs: { id: `id-${part.slice(1)}`, label: part.slice(1) } }
                : { type: 'text', text: part },
            ),
        })),
      }),
    /** The names in the open list, the chosen one with a star. Null if it is closed. */
    list() {
      const el = document.querySelector<HTMLElement>('ul.mentions')
      if (!el || el.hidden) return null
      return [...el.children].map((li) => li.textContent + (li.getAttribute('aria-selected') === 'true' ? '*' : ''))
    },
    mentioned: () => mentionsOf(text),
    mentionedIn: (row: string) => mentionsIn(row),
    /** What was written since the last time, as one row, or null. */
    take() {
      if (binding.waiting) return null
      const row = out.length ? encodeRow(Y.mergeUpdates(out)) : null
      out = []
      return row
    },
    receive(row: string) {
      const t = performance.now()
      binding.receive(decodeRow(row), 'row')
      if (timed) void document.body.offsetHeight
      spent.receive.push(performance.now() - t)
    },
    texts: () => lines().map((line) => placed(line).text),
    /** kind, indent and tick|text with marks, one per line; a mention as [@Ann]. */
    shape: () =>
      lines().map(({ attrs, content }) => {
        const part = (node: Node) => {
          const text = node.isText ? node.text! : `[${shown(node)}]`
          const marks = node.marks.map(({ type, attrs }) => type.name + (attrs.href ? `=${attrs.href}` : ''))
          return marks.length ? `<${marks.sort().join('+')}:${text}>` : text
        }
        return `${attrs.kind}${attrs.indent || ''}${attrs.checked ? '!' : ''}|${content.content.map(part).join('')}`
      }),
    json: () => JSON.stringify(ed.editor.getJSON()),
    /** Where the editor, Yjs and the page itself disagree. */
    problems() {
      const bad = [...errors]
      const { doc: drawn, ends } = binding.drawn()
      if (!drawn.eq(ed.editor.state.doc))
        bad.push(`editor and Yjs differ: ${JSON.stringify(drawn.toJSON())} / ${ed.json()}`)
      if (ends.join() !== binding.ends.join()) bad.push('the list of line ends is wrong')
      const page = [...document.querySelectorAll('.ProseMirror p')].map((p) => {
        const copy = p.cloneNode(true) as HTMLElement
        // It shows the name as it is now, the document has the one from when it was made.
        for (const el of copy.querySelectorAll<HTMLElement>('[data-type=mention]'))
          el.textContent = `@${el.dataset.label}`
        return copy.textContent
      })
      if (JSON.stringify(page) !== JSON.stringify(ed.texts())) {
        bad.push(`the page shows ${JSON.stringify(page)}, the editor has ${JSON.stringify(ed.texts())}`)
      }
      return bad
    },
    find(word: string, end = false): number {
      let at: number | undefined
      ed.editor.state.doc.forEach((line, pos) => {
        if (at !== undefined) return
        const { text, from, to } = placed(line)
        const i = text.indexOf(word)
        if (i >= 0) at = pos + 1 + (end ? to[i + word.length - 1]! : from[i]!)
      })
      if (at === undefined) throw new Error(`no "${word}" in ${JSON.stringify(ed.texts())}`)
      return at
    },
    setSelection(anchor: number, head = anchor) {
      const { state, view } = ed.editor
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, anchor, head)))
      view.focus()
    },
    /** Selects from before one word to after another; backwards on request. */
    select(from: string, to = from, back = false) {
      const [a, b] = [ed.find(from), ed.find(to, true)]
      ed.setSelection(back ? b : a, back ? a : b)
    },
    /** From one position to another, each moved into a line if it is between two. */
    pick(from: number, to = from) {
      const { doc } = ed.editor.state
      const near = (pos: number) => (doc.resolve(pos).depth ? pos : pos === doc.content.size ? pos - 1 : pos + 1)
      ed.setSelection(near(from), near(to))
    },
    caret: (word: string, end = true) => ed.setSelection(ed.find(word, end)),
    /** The selection as text around it, from the editor and from the browser. */
    where() {
      const { state, view } = ed.editor
      const { anchor, head, from, to } = state.selection
      const all = (a: number, b: number) => state.doc.textBetween(a, b, '\n', shown)
      const dom = getSelection()!
      const inside = dom.rangeCount && place.contains(dom.anchorNode)
      const at = inside
        ? [view.posAtDOM(dom.anchorNode!, dom.anchorOffset), view.posAtDOM(dom.focusNode!, dom.focusOffset)]
        : null
      return {
        before: all(0, from).slice(-12),
        inside: all(from, to),
        after: all(to, state.doc.content.size).slice(0, 12),
        backwards: head < anchor,
        browserAgrees: at !== null && at[0] === anchor && at[1] === head,
      }
    },
    paste(data: Record<string, string>) {
      const clipboardData = new DataTransfer()
      for (const [type, value] of Object.entries(data)) clipboardData.setData(type, value)
      ed.editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    },
    copy(): Record<string, string> {
      const clipboardData = new DataTransfer()
      ed.editor.view.dom.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }))
      return { 'text/html': clipboardData.getData('text/html'), 'text/plain': clipboardData.getData('text/plain') }
    },
  }
  return ed
}

/** What the tests use in the page, by name. */
export type App = ReturnType<typeof createApp>
declare global {
  var ed: App
  var start: (options?: StartOptions) => void
  var hacked: number | undefined
}
globalThis.start = (options) => {
  globalThis.ed = createApp(options)
}
