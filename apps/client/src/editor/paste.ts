import { LINE, MAX_INDENT, type LineAttributes } from '@graphbrain/description'
import { Fragment, Slice, type Schema } from '@tiptap/pm/model'

/** Plain text, a line for each line. */
export const plainLines = (text: string, schema: Schema, attrs: LineAttributes = LINE): Slice => {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => schema.nodes.line!.create({ ...attrs, checked: false }, line ? schema.text(line) : null))
  return new Slice(Fragment.from(lines), 1, 1)
}

const BLOCK =
  /^(P|DIV|H[1-6]|LI|UL|OL|DL|DT|DD|PRE|BLOCKQUOTE|TABLE|THEAD|TBODY|TFOOT|TR|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|FIGURE|FIGCAPTION|DETAILS|SUMMARY|BODY|HR)$/
const SKIP = /^(SCRIPT|STYLE|HEAD|TITLE|META|LINK|TEMPLATE|NOSCRIPT|SVG|BUTTON)$/i
const isList = (el: globalThis.Node | null) => /^(UL|OL)$/.test(el?.nodeName ?? '')
const isCell = (el: globalThis.Node) => /^T[DH]$/.test(el.nodeName)

/** `lists` is how many lists it is in. */
type Context = { attrs: LineAttributes; lists: number }

/** Any HTML as a list of lines, each a <p> with the kind, indent and tick as data attributes. */
export function flatten(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  const out = document.createElement('div')
  let line: HTMLElement | null = null
  const start = (attrs: LineAttributes) => {
    line = out.appendChild(document.createElement('p'))
    for (const [key, value] of Object.entries(attrs)) line.dataset[key] = String(value)
    return line
  }

  const own = body.querySelectorAll<HTMLElement>('[data-line]')
  if (own.length && body.querySelector('[data-pm-slice]')) {
    // Copied from this editor. See copy.ts.
    for (const copied of own) {
      const { kind, indent, checked } = { ...LINE, ...copied.dataset } as LineAttributes
      start({ kind, indent, checked }).append(...copied.childNodes)
    }
    out.firstElementChild!.setAttribute(
      'data-pm-slice',
      body.querySelector('[data-pm-slice]')!.getAttribute('data-pm-slice')!,
    )
    return out.innerHTML
  }

  /** Text, inside copies of the inline elements around it. */
  const text = (value: string, node: globalThis.Node, { attrs }: Context) => {
    let el: globalThis.Node = document.createTextNode(value)
    for (let up = node.parentNode; up && up !== body; up = up.parentNode) {
      if (BLOCK.test(up.nodeName) || isCell(up) || attrs.kind === 'code') continue
      const wrap = up.cloneNode(false)
      wrap.appendChild(el)
      el = wrap
    }
    ;(line ?? start(attrs)).append(el)
  }
  const codeText = (node: Text, context: Context) => {
    const parts = node.data.replace(/\r\n?/g, '\n').split('\n')
    parts.forEach((part, i) => {
      if (i) {
        if (!line) start(context.attrs)
        line = null
      }
      if (part) text(part, node, context)
    })
  }
  const itemAttributes = (item: HTMLElement, attrs: LineAttributes): LineAttributes => {
    const box = item.querySelector(
      ':scope > input[type=checkbox], :scope > label input[type=checkbox], :scope > p > input[type=checkbox]',
    )
    const isCheck = box || item.getAttribute('role') === 'checkbox' || item.dataset.checked !== undefined
    const checked =
      box?.hasAttribute('checked') || item.getAttribute('aria-checked') === 'true' || item.dataset.checked === 'true'
    return { ...attrs, kind: isCheck ? 'check' : item.parentNode?.nodeName === 'OL' ? 'number' : 'bullet', checked }
  }
  const walk = (node: globalThis.Node, context: Context) => {
    if (node instanceof Text) {
      if (context.attrs.kind === 'code') codeText(node, context)
      else if (line || node.data.trim()) text(node.data, node, context)
      return
    }
    if (!(node instanceof HTMLElement) || SKIP.test(node.nodeName)) return
    if (node.nodeName === 'BR') {
      if (node.className === 'Apple-interchange-newline') return // the browser's mark for the end of what was copied
      if (!line) start(context.attrs)
      line = null // the last <br> of a block only gives it height
      return
    }
    const isBlock = BLOCK.test(node.nodeName)
    let { attrs } = context
    if (isBlock) line = null
    if (isList(node)) attrs = { ...attrs, indent: Math.min(context.lists, MAX_INDENT) }
    else if (node.nodeName === 'LI') attrs = itemAttributes(node, attrs)
    else if (/^H[1-6]$/.test(node.nodeName)) attrs = { ...attrs, kind: attrs.kind === 'text' ? 'heading' : attrs.kind }
    else if (node.nodeName === 'PRE') attrs = { ...LINE, kind: 'code' }
    const inner = { attrs, lists: context.lists + (isList(node) ? 1 : 0) }
    const had = out.childElementCount
    for (const child of node.childNodes) {
      walk(child, inner)
      // Only the first line of an item has the bullet; what follows in it is text below.
      if (node.nodeName === 'LI' && out.childElementCount > had && !line) {
        inner.attrs = { ...attrs, kind: 'text', checked: false }
      }
    }
    if (isCell(node) && node.nextElementSibling) text(' ', node, context)
    if (node.nodeName === 'P' && out.childElementCount === had && !isList(node.parentNode)) start(attrs) // an empty paragraph
    if (isBlock) line = null
  }
  for (const child of body.childNodes) walk(child, { attrs: LINE, lists: 0 })
  return out.innerHTML
}
