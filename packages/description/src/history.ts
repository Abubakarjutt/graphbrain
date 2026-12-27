import * as Y from 'yjs'
import { loadDescription, loadRows, textOf } from './lines'
import { keepFormatting } from './copies'
import { isLineEnd, isMention, mentionText } from './objects'
import { decodeRow, encodeRow } from './rows'

/** One row in place of many, with the text that people deleted. It stays on the server. */
export const historyRow = (rows: string[]): string =>
  encodeRow(Y.encodeStateAsUpdate(loadDescription(rows, { keepDeleted: true })))

/** One row in place of many, without deleted text, for the devices. Never merge it back into history: its gaps would replace the text there. */
export const deviceRow = (rows: string[]): string => encodeRow(Y.encodeStateAsUpdate(loadDescription(rows)))

/** What a piece of the text says: a letter, or a mention, which is one character. */
function says(content: unknown, i: number): string | null {
  if (content instanceof Y.ContentString) return content.str[i]!
  if (content instanceof Y.ContentEmbed && isMention(content.embed)) return mentionText(content.embed)
  return null
}

type Piece = { client: number; clock: number; length: number; text: string }

/** Every character in the rows by its id, `client:clock`, and the ids that a row says were deleted. */
function read(rows: string[]) {
  const typed = new Map<string, string>()
  const deleted = new Set<string>()
  for (const row of rows) {
    const { structs, ds } = Y.decodeUpdate(decodeRow(row))
    for (const struct of structs) {
      const content = 'content' in struct ? struct.content : null
      if (says(content, 0) === null) continue
      for (let i = 0; i < struct.length; i++) typed.set(`${struct.id.client}:${struct.id.clock + i}`, says(content, i)!)
    }
    for (const [client, ranges] of ds.clients)
      for (const { clock, len } of ranges) for (let i = 0; i < len; i++) deleted.add(`${client}:${clock + i}`)
  }
  return { typed, deleted }
}
/** Characters typed one after the other, together. */
function pieces(typed: [id: string, text: string][]): Piece[] {
  const out: Piece[] = []
  const chars = typed.map(([id, text]) => {
    const [client, clock] = id.split(':').map(Number) as [number, number]
    return { client, clock, text }
  })
  for (const { client, clock, text } of chars.sort((a, b) => a.client - b.client || a.clock - b.clock)) {
    const last = out.at(-1)
    if (last?.client === client && last.clock + last.length === clock) {
      last.text += text
      last.length++
    } else out.push({ client, clock, length: 1, text })
  }
  return out
}

/** All text ever typed that the rows still have, deleted or not. */
export const everTyped = (rows: string[]): string[] => pieces([...read(rows).typed]).map(({ text }) => text)

export type LostText = { text: string; line: string | null; client: number }

/**
 * Text that is not in the document although nobody deleted it, with the line it was typed in as far as the
 * rows still have it. When an app replaces a line by a copy, its row names what it deleted, so text it had
 * not seen yet disappears without being named. Look before the rows are compacted for devices: that row no
 * longer shows the difference. Text that waits for a missing row, and copies dropped after several undos,
 * are not lost.
 */
export function lostText(rows: string[]): LostText[] {
  const { typed, deleted } = read(rows)
  const { store } = loadRows(rows, true)
  const itemAt = (client: number, clock: number) => {
    const structs = store.clients.get(client)
    return structs && clock < Y.getState(store, client) ? structs[Y.findIndexSS(structs, clock)] : undefined
  }
  const gone = [...typed].filter(([id]) => {
    const [client, clock] = id.split(':').map(Number) as [number, number]
    return !deleted.has(id) && itemAt(client, clock)?.deleted
  })
  return pieces(gone).map(({ text, client, clock }) => {
    const item = itemAt(client, clock)
    return { text, client, line: item instanceof Y.Item ? lineAround(item) : null }
  })
}

/** The text of the line an item is in, with what was deleted from it. */
function lineAround(item: Y.Item): string | null {
  const isEnd = ({ content }: Y.Item) => content instanceof Y.ContentEmbed && isLineEnd(content.embed)
  let first = item
  while (first.left && !isEnd(first.left)) first = first.left
  let line = ''
  for (let i: Y.Item | null = first; i && !isEnd(i); i = i.right)
    if (i.countable) for (let n = 0; n < i.length; n++) line += says(i.content, n) ?? ''
  return line || null
}

/** The description as somebody saw it, from its history row and the small snapshot taken then. */
export function asSeen(history: string, snapshot: Uint8Array): Y.Doc {
  const seen = new Y.Doc()
  keepFormatting(textOf(seen))
  return Y.createDocFromSnapshot(loadDescription([history], { keepDeleted: true }), Y.decodeSnapshot(snapshot), seen)
}
