import { Node, type Editor } from '@tiptap/core'
import { Mention, type MentionOptions } from '@tiptap/extension-mention'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import type { SuggestionOptions, SuggestionProps } from '@tiptap/suggestion'
import { META } from './binding'
import { shown } from './placed'

/** Somebody who may be mentioned here. `id` is their membership. */
export type Person = { id: string; name: string }

const MAX_SHOWN = 8
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/** People by the start of any part of their name, without accents. */
export function matching(people: Person[], query: string): Person[] {
  const start = plain(query)
  const fits = ({ name }: Person) =>
    plain(name).startsWith(start) ||
    plain(name)
      .split(/\s+/)
      .some((part) => part.startsWith(start))
  return people.filter(fits).slice(0, MAX_SHOWN)
}

type Props = SuggestionProps<Person, Person>

/** Replaces "@an" by the person, with a space behind it if there is none. */
const pick: NonNullable<SuggestionOptions<Person, Person>['command']> = ({ editor, range, props: { id, name } }) => {
  const { state, view } = editor
  const { schema } = state
  const $to = state.doc.resolve(range.to)
  const marks = $to.marks()
  const mention = schema.nodes.mention!.create({ id, label: name }, null, marks)
  const space = $to.nodeAfter?.text?.startsWith(' ') ? [] : [schema.text(' ', marks)]
  const tr = state.tr.replaceWith(range.from, range.to, [mention, ...space])
  tr.setSelection(TextSelection.create(tr.doc, range.from + 2)).setMeta(META.ownStep, true)
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

/** What typing "@" does, for a button. */
export function startMention({ view }: Editor) {
  const { state } = view
  const { $from, from, to } = state.selection
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, 'x').at(-1)
  view.dispatch(state.tr.insertText(before && before.trim() ? ' @' : '@', from, to).scrollIntoView())
  view.focus()
}

let lists = 0
/** The list. The focus stays in the text; arrows, Enter, Tab and Escape work the list while it is open. */
function list() {
  const listId = `mentions-${++lists}`
  let el: HTMLUListElement | null = null
  let props: Props
  let items: Person[] = []
  let at = 0

  const place = () => {
    const cursor = props.clientRect?.()
    if (!el || !cursor) return
    const { offsetWidth, offsetHeight } = el
    const fitsBelow = cursor.bottom + offsetHeight + 4 <= innerHeight
    el.style.left = `${Math.max(8, Math.min(cursor.left, innerWidth - offsetWidth - 8))}px`
    el.style.top = `${fitsBelow ? cursor.bottom + 4 : Math.max(8, cursor.top - offsetHeight - 4)}px`
  }
  const draw = () => {
    if (!el) return
    const { dom } = props.editor.view
    el.replaceChildren(
      ...items.map((person, i) => {
        const option = document.createElement('li')
        option.id = `${listId}-${i}`
        option.textContent = person.name
        option.setAttribute('role', 'option')
        option.setAttribute('aria-selected', String(i === at))
        option.addEventListener('mousedown', (event) => {
          event.preventDefault()
          props.command(person)
        })
        return option
      }),
    )
    el.hidden = !items.length
    if (items.length) {
      dom.setAttribute('aria-controls', listId)
      dom.setAttribute('aria-activedescendant', `${listId}-${at}`)
    } else leave()
    place()
  }
  const leave = () => {
    for (const name of ['aria-controls', 'aria-activedescendant']) props?.editor.view.dom.removeAttribute(name)
  }
  return {
    onStart(next: Props) {
      props = next
      items = []
      at = 0
      el = document.createElement('ul')
      el.id = listId
      el.className = 'mentions'
      el.setAttribute('role', 'listbox')
      el.setAttribute('aria-label', 'People')
      // Beside the editor when that is in a dialog: the page behind one cannot be clicked.
      ;(props.editor.view.dom.closest('dialog') ?? document.body).append(el)
      draw()
    },
    onUpdate(next: Props) {
      const changed = next.query !== props.query
      props = next
      if (next.loading) return // the items follow
      items = next.items
      at = changed ? 0 : Math.min(at, Math.max(0, items.length - 1))
      draw()
    },
    onExit() {
      el?.remove()
      el = null
      leave()
    },
    onKeyDown({ event }: { event: KeyboardEvent }) {
      if (!el || !items.length || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        at = (at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
        draw()
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        props.command(items[at]!)
        return true
      }
      return false
    },
  }
}

/**
 * The list opens because of what this person types. Not because the cursor is put behind an old "@", or
 * undo, a paste or somebody else's edit leaves it there: the next Enter would insert a person.
 */
function opening() {
  let active: boolean | undefined
  let from: number | undefined
  return {
    allow({ state, isActive }: { state: EditorState; isActive?: boolean }) {
      active = isActive
      return state.selection.$from.parent.attrs.kind !== 'code'
    },
    shouldShow({ transaction: tr, range }: { transaction: Transaction; range: { from: number } }) {
      const typed = tr.docChanged && !tr.getMeta(META.row) && !tr.getMeta('paste')
      const show = typed || Boolean(active && (tr.docChanged || range.from === from))
      if (show) from = range.from
      return show
    },
  }
}

/**
 * Pasted or dropped HTML. Any page can imitate a mention. It is one only if it names somebody who may be
 * mentioned here, and then with that person's own name. Otherwise it is the text that it shows. This changes the
 * elements that `flatten` goes on to read: HTML written out and read again can be other elements.
 */
export function checkMentions(body: HTMLElement, people: Person[]) {
  for (const el of body.querySelectorAll<HTMLElement>('[data-type=mention], [data-unknown]')) {
    const person = el.matches('span[data-type=mention]') ? people.find(({ id }) => id === el.dataset.id) : undefined
    el.removeAttribute('data-unknown')
    if (person) {
      el.dataset.label = person.name
      el.textContent = `@${person.name}`
    } else el.removeAttribute('data-type')
  }
}

/**
 * `people()` gives those who may be mentioned here. It is asked again whenever that matters, so it can
 * change while the editor is open.
 */
export const mentionExtensions = (people: () => Person[]) => [
  Mention.extend<MentionOptions<Person, Person>>({
    priority: 1100, // before the keys of the line, or Enter would split it
    addAttributes: () => ({
      id: { default: null, renderHTML: ({ id }) => ({ 'data-id': id }), parseHTML: (el) => el.dataset.id },
      label: {
        default: null,
        renderHTML: ({ label }) => ({ 'data-label': label }),
        parseHTML: (el) => el.dataset.label,
      },
    }),
    // Takes what it finds. The editor also reads its own page with this, after typing over the end of a
    // line for example, and then somebody who has left must stay a mention. `checkMentions` checks what
    // comes from outside.
    parseHTML: () => [{ tag: 'span[data-type="mention"][data-id][data-label]' }],
  }).configure({
    deleteTriggerWithBackspace: true, // Backspace takes the whole mention
    renderText: ({ node }) => shown(node),
    // The name as it is now, if it is known: the stored one can be old, or made up by a changed app.
    renderHTML: ({ options, node }) => {
      const person = people().find(({ id }) => id === node.attrs.id)
      return ['span', options.HTMLAttributes, person ? `@${person.name}` : shown(node)]
    },
    suggestion: {
      items: ({ query }) => matching(people(), query),
      ...opening(),
      command: pick,
      render: list,
    },
  }),
  Node.create({
    name: 'unknown',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: false,
    addAttributes: () => ({
      data: {
        default: null,
        renderHTML: ({ data }) => ({ 'data-unknown': JSON.stringify(data) }),
        parseHTML: (el) => JSON.parse(el.dataset.unknown!),
      },
    }),
    parseHTML: () => [{ tag: 'span[data-unknown]' }],
    renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, '[...]'],
    renderText: () => '[...]',
  }),
]
