import { LINE, MAX_INDENT, type LineAttributes } from '@graphbrain/description'
import { Fragment, Slice, type Schema } from '@tiptap/pm/model'
import { linkTarget } from './links'
import { checkMentions, type Person } from './mentions'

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
const SKIP =
  /^(SCRIPT|STYLE|HEAD|TITLE|META|LINK|TEMPLATE|NOSCRIPT|SVG|MATH|BUTTON|IFRAME|OBJECT|VIDEO|AUDIO|CANVAS|SELECT|TEXTAREA)$/i
const isList = (el: globalThis.Node | null) => /^(UL|OL)$/.test(el?.nodeName ?? '')
const isCell = (el: globalThis.Node) => /^T[DH]$/.test(el.nodeName)

/**
 * One property's value out of a style attribute. The page's CSP blocks inline styles, so `el.style` is empty
 * even though the attribute is kept; the attribute is what pasted HTML from other editors carries bold and
 * italic in. Google Docs writes them here.
 */
const cssValue = (style: string, property: string) =>
  new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'i').exec(style)?.[1]?.replace(/!important/i, '').trim() ?? ''

/**
 * An empty copy of an element inside a line, with only what the editor knows. Null for all others: what is in
 * those counts as if they were not there. Anything new must be named here, or it does not get in.
 *
 * The bold and italic that other editors put on a span as a style become the tags this editor parses, so
 * pasted emphasis stays. The tags it knows stay as they are.
 */
function inlineCopy(el: globalThis.Node): HTMLElement | null {
  if (!(el instanceof HTMLElement)) return null
  const name = el.nodeName
  // Google Docs has its bold and italic here, and a <b> around everything that is not bold. The page's CSP
  // blocks inline styles, so el.style is empty; the attribute itself is what the paste carries. An explicit
  // font-weight or font-style decides even on a tag that would be bold or italic by name, so the Google Docs
  // wrapper <b style="font-weight:normal"> stays plain and does not bold everything nested inside it.
  const inline = el.getAttribute('style') ?? ''
  const weight = cssValue(inline, 'font-weight')
  const style = cssValue(inline, 'font-style')
  const bold = weight === '' ? /^(B|STRONG)$/.test(name) : /^(bold|bolder)$/i.test(weight) || Number(weight) >= 700
  const italic = style === '' ? /^(I|EM)$/.test(name) : /^(italic|oblique)/i.test(style)
  const target = el.nodeName === 'A' ? linkTarget(el.getAttribute('href') ?? '') : null
  const mention = el.nodeName === 'SPAN' && el.dataset.type === 'mention'
  if (!bold && !italic && target === null && !mention && !/^(B|STRONG|I|EM|CODE)$/.test(name)) return null

  const doc = el.ownerDocument
  // What the editor parses: the styles become tags, and the tags it knows stay.
  const wrappers: [string, Record<string, string>][] = []
  if (bold) wrappers.push(['strong', {}])
  if (italic) wrappers.push(['em', {}])
  if (target !== null) wrappers.push(['a', { href: target }])
  if (name === 'CODE') wrappers.push(['code', {}])
  // Those that are left have been through `checkMentions`.
  if (mention)
    wrappers.push([
      'span',
      { 'data-type': 'mention', 'data-id': el.getAttribute('data-id') ?? '', 'data-label': el.getAttribute('data-label') ?? '' },
    ])
  let copy: HTMLElement | null = null
  for (const [tag, attrs] of [...wrappers].reverse()) {
    const wrap = doc.createElement(tag)
    for (const [key, value] of Object.entries(attrs)) wrap.setAttribute(key, value)
    if (copy) wrap.append(copy)
    copy = wrap
  }
  return copy
}
/** The same with everything in it. */
function inlineCopies(nodes: Iterable<globalThis.Node>): globalThis.Node[] {
  return [...nodes].flatMap((node) => {
    if (node instanceof Text) return [node.cloneNode()]
    if (SKIP.test(node.nodeName)) return []
    const inside = inlineCopies(node.childNodes)
    const copy = inlineCopy(node)
    copy?.append(...inside)
    return copy ? [copy] : inside
  })
}

/** `lists` is how many lists it is in. */
type Context = { attrs: LineAttributes; lists: number }

/** Any HTML as a list of lines, each a <p> with the kind, indent and tick as data attributes. */
export function flatten(html: string, people: Person[] = []): string {
  // All of this stays in the parser's own document. In the page's, an <img onerror> runs its script at once,
  // even if it is never shown.
  const page = new DOMParser().parseFromString(html, 'text/html')
  const { body } = page
  checkMentions(body, people)
  const out = page.createElement('div')
  let line: HTMLElement | null = null
  const start = (attrs: LineAttributes) => {
    line = out.appendChild(page.createElement('p'))
    for (const [key, value] of Object.entries(attrs)) line.dataset[key] = String(value)
    return line
  }

  const own = body.querySelectorAll<HTMLElement>('[data-line]')
  if (own.length && body.querySelector('[data-pm-slice]')) {
    // Copied from this editor. See copy.ts.
    for (const copied of own) {
      const { kind, indent, checked } = { ...LINE, ...copied.dataset } as LineAttributes
      start({ kind, indent, checked }).append(...inlineCopies(copied.childNodes))
    }
    // Whether the first and last line are whole. Its third part would be nodes to put around them; there are none.
    const [, from = 1, to = 1] =
      /^([01]) ([01]) /.exec(body.querySelector<HTMLElement>('[data-pm-slice]')!.dataset.pmSlice!) ?? []
    out.firstElementChild!.setAttribute('data-pm-slice', `${from} ${to} []`)
    return out.innerHTML
  }

  /** Text, inside copies of the inline elements around it. */
  const text = (value: string, node: globalThis.Node, { attrs }: Context) => {
    let el: globalThis.Node = page.createTextNode(value)
    for (let up = node.parentNode; up && up !== body; up = up.parentNode) {
      if (BLOCK.test(up.nodeName) || isCell(up) || attrs.kind === 'code') continue
      const wrap = inlineCopy(up)
      if (!wrap) continue
      wrap.append(el)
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
