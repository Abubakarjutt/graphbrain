import type { LineAttributes } from '@graphbrain/description'
import { DOMSerializer, type Fragment, type Schema, type Slice } from '@tiptap/pm/model'
import { numbersOf } from './numbers'
import { shown } from './placed'

// Copying out: real lists, headings and code, so that other apps show what this one did. Each line also
// says what it is here, in `data-line` and the attributes of a line, so `flatten` reads it back exactly.

type Tag = 'ul' | 'ol'
const TAGS: { [kind in LineAttributes['kind']]?: Tag } = { bullet: 'ul', check: 'ul', number: 'ol' }

export class Copier extends DOMSerializer {
  #inside: DOMSerializer
  constructor(schema: Schema) {
    const inside = DOMSerializer.fromSchema(schema)
    super(inside.nodes, inside.marks)
    this.#inside = inside
  }

  override serializeFragment(
    fragment: Fragment,
    options?: { document?: Document },
    target?: HTMLElement | DocumentFragment,
  ) {
    const doc = options?.document ?? document
    const out = target ?? doc.createDocumentFragment()
    const lines = fragment.content
    if (lines[0]?.type.name !== 'line') return this.#inside.serializeFragment(fragment, options, out)

    const numbers = numbersOf(lines.map((line) => line.attrs as LineAttributes))
    /** The lists that are open, from the outside in. */
    let open: { el: HTMLElement; tag: Tag; checks: boolean; indent: number }[] = []
    let code: HTMLElement | null = null
    lines.forEach((line, i) => {
      const { kind, indent, checked } = line.attrs as LineAttributes
      const fill = (el: HTMLElement) => {
        Object.assign(el.dataset, { line: '', kind, indent, checked })
        this.#inside.serializeFragment(line.content, options, el)
        return el
      }
      // Part of a line, or one line: other apps should get the words, not a list or a heading around them.
      if (lines.length === 1) {
        out.appendChild(fill(doc.createElement('p')))
        return
      }
      if (kind === 'code') {
        open = []
        if (code) code.append('\n')
        else {
          code = doc.createElement('code')
          out.appendChild(doc.createElement('pre')).append(code)
        }
        code.append(fill(doc.createElement('span')))
        return
      }
      code = null
      const tag = TAGS[kind]
      if (!tag) {
        open = []
        out.appendChild(fill(doc.createElement(kind === 'heading' ? 'h2' : 'p')))
        return
      }
      const checks = kind === 'check'
      open = open.filter(
        (list) => list.indent < indent || (list.indent === indent && list.tag === tag && list.checks === checks),
      )
      let list = open.at(-1)
      if (!list || list.indent < indent) {
        const el = doc.createElement(tag)
        if (tag === 'ol' && numbers[i]! > 1) el.setAttribute('start', String(numbers[i]))
        if (checks) el.dataset.type = 'taskList'
        ;(list?.el.lastElementChild ?? out).appendChild(el)
        list = { el, tag, checks, indent }
        open.push(list)
      }
      const item = list.el.appendChild(doc.createElement('li'))
      if (checks) {
        Object.assign(item.dataset, { type: 'taskItem', checked })
        const box = item.appendChild(doc.createElement('input'))
        box.type = 'checkbox'
        box.toggleAttribute('checked', checked)
      }
      item.append(fill(doc.createElement('p')))
    })
    return out
  }
}

/** The plain text of what is copied: a line for each line. */
export const copiedText = ({ content }: Slice): string =>
  content.content.map((line) => (line.isInline ? shown(line) : line.content.content.map(shown).join(''))).join('\n')
