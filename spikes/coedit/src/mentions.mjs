// Mentions in the editor: the node, what may be pasted as one, and the list behind "@".
import { Node } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { Mention } from '@tiptap/extension-mention'
import { shown } from './objects.mjs'

const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const matching = (people, query) => people.filter(({ name }) => plain(name).split(/\s+/).some((part) => part.startsWith(plain(query))) || plain(name).startsWith(plain(query))).slice(0, 8)

/** Replaces "@an" by the person, with a space behind it if there is none. A step of undo of its own. */
function pick({ editor, range, props: { id, name } }) {
  const { state, view } = editor
  const { schema } = state
  const spaced = state.doc.resolve(range.to).nodeAfter?.text?.startsWith(' ')
  const marks = state.doc.resolve(range.to).marks()
  const tr = state.tr.replaceWith(range.from, range.to, [schema.nodes.mention.create({ id, label: name }, null, marks), ...(spaced ? [] : [schema.text(' ', marks)])])
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, range.from + 2)).setMeta('ownStep', true).scrollIntoView())
  view.focus()
}

/** The list. The focus stays in the text; arrows, Enter, Tab and Escape work the list while it is open. */
function list() {
  let el, props, items = [], at = 0
  const draw = () => {
    const dom = props.editor.view.dom
    el.replaceChildren(...items.map(({ name }, i) => {
      const option = Object.assign(document.createElement('li'), { id: `mention-${i}`, textContent: name })
      option.setAttribute('role', 'option'); option.setAttribute('aria-selected', i === at)
      option.addEventListener('mousedown', (event) => { event.preventDefault(); props.command(items[i]) })
      return option
    }))
    el.hidden = !items.length
    if (items.length) dom.setAttribute('aria-activedescendant', `mention-${at}`); else dom.removeAttribute('aria-activedescendant')
    const place = props.clientRect?.()
    if (place) Object.assign(el.style, { position: 'fixed', left: `${place.left}px`, top: `${place.bottom}px` })
  }
  return {
    onStart(next) {
      props = next; items = []; at = 0
      el = document.createElement('ul'); el.className = 'mentions'; el.setAttribute('role', 'listbox')
      document.body.append(el); draw()
    },
    onUpdate(next) {
      const changed = next.query !== props.query
      props = next
      if (next.loading) return // the items follow
      items = next.items; at = changed ? 0 : Math.min(at, Math.max(0, items.length - 1)); draw()
    },
    onExit() { el?.remove(); el = null; props?.editor.view.dom.removeAttribute('aria-activedescendant') },
    onKeyDown({ event }) {
      if (!el || !items.length || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { at = (at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; draw(); return true }
      if (event.key === 'Enter' || event.key === 'Tab') { props.command(items[at]); return true }
      return false
    },
  }
}

/**
 * The list opens because of what this person types. Not because the cursor is put behind an old "@", or
 * undo, a paste or somebody else's edit leaves it there: the next Enter would insert a person.
 */
function opening() {
  let active, from
  return {
    allow: ({ state, isActive }) => { active = isActive; return state.selection.$from.parent.attrs.kind !== 'code' },
    shouldShow({ transaction: tr, range }) {
      const typed = tr.docChanged && !tr.getMeta('row') && !tr.getMeta('paste')
      const show = typed || Boolean(active && (tr.docChanged || range.from === from))
      if (show) from = range.from
      return show
    },
  }
}

/**
 * Pasted or dropped HTML. Any page can imitate a mention. It is one only if it names somebody who may be
 * mentioned here, and then with that person's own name. Otherwise it is the text that it shows.
 */
function pasted(html, people) {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  const found = body.querySelectorAll('[data-type=mention], [data-unknown]')
  if (!found.length) return html
  for (const el of found) {
    const person = el.matches('span[data-type=mention]') && people.find(({ id }) => id === el.dataset.id)
    el.removeAttribute('data-unknown')
    if (person) { el.dataset.label = person.name; el.textContent = `@${person.name}` } else el.removeAttribute('data-type')
  }
  return body.innerHTML
}

/** `people()` gives those who may be mentioned here: [{ id, name }]. */
export const mentionExtensions = (people) => [
  Mention.extend({
    priority: 1100, // before the keys of the line, or Enter would split it
    addAttributes: () => ({
      id: { default: null, renderHTML: ({ id }) => ({ 'data-id': id }), parseHTML: (el) => el.dataset.id },
      label: { default: null, renderHTML: ({ label }) => ({ 'data-label': label }), parseHTML: (el) => el.dataset.label },
    }),
    // Takes what it finds. The editor also reads its own page with this, after typing over the end of a line
    // for example, and then somebody who has left must stay a mention. `pasted` checks what comes from outside.
    parseHTML: () => [{ tag: 'span[data-type="mention"][data-id][data-label]' }],
    addProseMirrorPlugins() { return [new Plugin({ props: { transformPastedHTML: (html) => pasted(html, people()) } }), ...this.parent()] },
  }).configure({
    deleteTriggerWithBackspace: true, // Backspace takes the whole mention
    renderText: ({ node }) => shown(node),
    renderHTML: ({ options, node }) => ['span', options.HTMLAttributes, shown(node)],
    suggestion: {
      items: ({ query }) => matching(people(), query),
      ...opening(),
      command: pick, render: list,
    },
  }),
  Node.create({
    name: 'unknown', group: 'inline', inline: true, atom: true, selectable: false,
    addAttributes: () => ({ data: { default: null, renderHTML: ({ data }) => ({ 'data-unknown': JSON.stringify(data) }), parseHTML: (el) => JSON.parse(el.dataset.unknown) } }),
    parseHTML: () => [{ tag: 'span[data-unknown]' }],
    renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, '[...]'],
    renderText: () => '[...]',
  }),
]
