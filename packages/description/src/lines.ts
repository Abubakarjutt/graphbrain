import * as Y from 'yjs'
import { Copies, keepFormatting } from './copies'
import { isLineEnd, isMention, mentionText } from './objects'
import { decodeRow } from './rows'

// A description is one Y.Text. A line ends in a small object, { l: id }, and what kind of line it is is
// kept beside the text, in the map `kinds`, under that id: `<id>:kind`, `<id>:indent`, `<id>:checked`.
// Only what differs from LINE is written. Attributes as formatting of a "\n" do not work: in Yjs
// formatting also takes what somebody inserts right behind it at the same time, so ticking an item
// ticked the one added after it. And a line's end that is deleted and brought back is a copy: with the
// id it is still the same line, with what others did to it meanwhile.

export const KINDS = ['text', 'heading', 'bullet', 'number', 'check', 'code'] as const
export type LineKind = (typeof KINDS)[number]
export type LineAttributes = { kind: LineKind; indent: number; checked: boolean }
export const LINE: LineAttributes = { kind: 'text', indent: 0, checked: false }
export const MAX_INDENT = 8

export const textOf = (doc: Y.Doc): Y.Text => doc.getText('lines')
export const kindsOf = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('kinds')

/** What a line has, or its default where a newer or changed app wrote something this one cannot show. */
export function lineAttributes(kinds: Y.Map<unknown>, id: string): LineAttributes {
  const [kind, indent, checked] = ['kind', 'indent', 'checked'].map((key) => kinds.get(`${id}:${key}`))
  return {
    kind: KINDS.find((known) => known === kind) ?? LINE.kind,
    indent: Number.isInteger(indent) ? Math.min(Math.max(indent as number, 0), MAX_INDENT) : LINE.indent,
    checked: checked === true,
  }
}

/**
 * The document that some rows make, in any order. In one step: loaded one by one, Yjs tidies up formatting
 * in between, and a word can lose its bold. Copies that several undos left are dropped, as every editor
 * does by itself. `keepDeleted` is for history; the app and what devices get must not have it.
 */
export function loadDescription(rows: string[], { keepDeleted = false } = {}): Y.Doc {
  const doc = loadRows(rows, keepDeleted)
  new Copies(textOf(doc)).settle('load')
  return doc
}
/**
 * The same, with the surplus copies still in it. A stored row that Yjs cannot read, alone or behind the
 * others, is left out: one bad row must not close the description to everybody.
 */
export function loadRows(rows: string[], keepDeleted: boolean): Y.Doc {
  const load = (some: string[]) => {
    const doc = new Y.Doc({ gc: !keepDeleted })
    keepFormatting(textOf(doc))
    if (some.length) Y.applyUpdate(doc, Y.mergeUpdates(some.map(decodeRow)))
    return doc
  }
  /** `good`, and of `more` what can be loaded with it. */
  const readable = (good: string[], more: string[]): string[] => {
    try {
      load([...good, ...more])
      return [...good, ...more]
    } catch {
      if (more.length === 1) return good
      const half = more.length >> 1
      return readable(readable(good, more.slice(0, half)), more.slice(half))
    }
  }
  try {
    return load(rows)
  } catch {
    return load(readable([], rows))
  }
}

/** The text with its mentions, one line per line. For search, e-mail and the like. */
export function plainText(doc: Y.Doc): string {
  const lines = ['']
  for (const { insert } of textOf(doc).toDelta() as { insert: unknown }[]) {
    if (isLineEnd(insert)) lines.push('')
    else
      lines[lines.length - 1] += typeof insert === 'string' ? insert : isMention(insert) ? mentionText(insert) : '[...]'
  }
  if (lines.length > 1 && !lines.at(-1)) lines.pop() // behind the last line's end
  return lines.join('\n')
}
