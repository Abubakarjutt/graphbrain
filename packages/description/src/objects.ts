import * as Y from 'yjs'
import { decodeRow } from './rows'

// The objects that can stand in a description's text, each one character long:
//   { l: id }          the end of a line
//   { m: id, n: name } a mention: the membership, and the name when it was made
//   anything else      from a newer app. It is shown as [...] and never changed.

export type LineEnd = { l: string }
/** `n` can be out of date, and a changed app can write any name there: look the person up by `m`. */
export type Mention = { m: string; n?: unknown }

const has = (value: unknown, key: string): boolean =>
  typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>)[key] === 'string'

export const isLineEnd = (value: unknown): value is LineEnd => has(value, 'l')
export const isMention = (value: unknown): value is Mention => !isLineEnd(value) && has(value, 'm')
export const mentionText = ({ m, n }: Mention) => `@${typeof n === 'string' ? n : m}`

/** Everybody mentioned in the text now, each once, in the order of the text. */
export function mentionsOf(text: Y.Text): string[] {
  const ids = new Set<string>()
  for (const { insert } of text.toDelta() as { insert: unknown }[]) if (isMention(insert)) ids.add(insert.m)
  return [...ids]
}

/**
 * Everybody one row brings into the text, read from the row alone. A mention taken out again in the same
 * row does not count; one that undo brought back does. Only for rows from people, not for a compacted
 * one. Whom to tell about it is decided by `newlyMentioned` in @graphbrain/domain.
 */
export function mentionsIn(row: string): string[] {
  const { structs, ds } = Y.decodeUpdate(decodeRow(row))
  const ids = new Set<string>()
  for (const { id, ...struct } of structs) {
    const content = 'content' in struct ? struct.content : null
    if (!(content instanceof Y.ContentEmbed) || !isMention(content.embed)) continue
    const deleted = ds.clients.get(id.client)?.some((r) => r.clock <= id.clock && id.clock < r.clock + r.len)
    if (!deleted) ids.add(content.embed.m)
  }
  return [...ids]
}
