import * as Y from 'yjs'
import { loadDescription, loadRows, textOf } from './lines'
import { keepFormatting } from './copies'
import { isLineEnd, isMention, mentionText } from './objects'
import { decodeRow, encodeRow } from './rows'

/** One row in place of many, with the text that people deleted. It stays on the server. */
export const historyRow = (rows: string[]): string =>
  encodeDoc(loadDescription(rows, { keepDeleted: true }))

/** One row in place of many, without deleted text, for the devices. Never merge it back into history: its gaps would replace the text there. */
export const deviceRow = (rows: string[]): string => encodeDoc(loadDescription(rows))

/** What a piece of the text says: letters, or a mention, which is one character. */
function says(content: unknown): string | null {
  if (content instanceof Y.ContentString) return content.str
  if (content instanceof Y.ContentEmbed && isMention(content.embed)) return mentionText(content.embed)
  return null
}

/** `length` counts characters. A mention has one, whatever it says. */
type Piece = { client: number; clock: number; length: number; text: string }

const end = ({ clock, length }: Piece) => clock + length
/** Only a piece of letters is ever cut. */
const cut = (piece: Piece, from: number, to: number): Piece =>
  from === piece.clock && to === end(piece)
    ? piece
    : { ...piece, clock: from, length: to - from, text: piece.text.slice(from - piece.clock, to - piece.clock) }

/**
 * The text in the rows, each character once, and what the rows say was deleted. In pieces, never by the
 * character: a few bytes can say that a million were deleted.
 */
function read(rows: string[]) {
  const updates = rows.flatMap((row) => {
    try {
      return Y.decodeUpdate(decodeRow(row))
    } catch {
      return [] // Loading leaves it out too.
    }
  })
  const all: Piece[] = []
  for (const { structs } of updates) {
    for (const struct of structs) {
      const text = 'content' in struct ? says(struct.content) : null
      if (text !== null) all.push({ ...struct.id, length: struct.length, text })
    }
  }
  const typed: Piece[] = []
  for (const piece of all.sort((a, b) => a.client - b.client || a.clock - b.clock)) {
    const last = typed.at(-1)
    const from = last?.client === piece.client ? Math.max(end(last), piece.clock) : piece.clock
    if (from < end(piece)) typed.push(cut(piece, from, end(piece)))
  }
  return { typed, deleted: Y.mergeDeleteSets(updates.map(({ ds }) => ds)) }
}
/** Characters typed one after the other, together. */
function joined(pieces: Piece[]): Piece[] {
  const out: (Piece & { texts: string[] })[] = []
  for (const piece of pieces) {
    const last = out.at(-1)
    if (last?.client === piece.client && end(last) === piece.clock) {
      last.texts.push(piece.text)
      last.length += piece.length
    } else out.push({ ...piece, texts: [piece.text] })
  }
  return out.map(({ texts, ...piece }) => ({ ...piece, text: texts.join('') }))
}

/** All text ever typed that the rows still have, deleted or not. */
export const everTyped = (rows: string[]): string[] => joined(read(rows).typed).map(({ text }) => text)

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
    const structs = store.clients.get(client)!
    return structs[Y.findIndexSS(structs, clock)]!
  }
  const gone: Piece[] = []
  for (const piece of typed) {
    const ranges = deleted.clients.get(piece.client) ?? []
    let at = piece.clock
    // Behind the state it waits for a missing row.
    const to = Math.min(end(piece), Y.getState(store, piece.client))
    let n = firstBehind(ranges, at)
    while (at < to) {
      const range = ranges[n]
      if (range && range.clock <= at) {
        at = range.clock + range.len
        n++
        continue
      }
      const item = itemAt(piece.client, at)
      const next = Math.min(to, item.id.clock + item.length, range?.clock ?? Infinity)
      if (item.deleted) gone.push(cut(piece, at, next))
      at = next
    }
  }
  return joined(gone).map(({ text, client, clock }) => {
    const item = itemAt(client, clock)
    return { text, client, line: item instanceof Y.Item ? lineAround(item) : null }
  })
}

/** The first range that ends behind this clock. They are sorted and do not overlap. */
function firstBehind(ranges: { clock: number; len: number }[], clock: number): number {
  let [low, high] = [0, ranges.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if (ranges[middle]!.clock + ranges[middle]!.len <= clock) low = middle + 1
    else high = middle
  }
  return low
}

/** The text of the line an item is in, with what was deleted from it. */
function lineAround(item: Y.Item): string | null {
  const isEnd = ({ content }: Y.Item) => content instanceof Y.ContentEmbed && isLineEnd(content.embed)
  let first = item
  while (first.left && !isEnd(first.left)) first = first.left
  let line = ''
  for (let i: Y.Item | null = first; i && !isEnd(i); i = i.right)
    line += says(i.content) ?? ''
  return line || null
}

/** A whole document as one row, such as that of `asSeen`. */
export const encodeDoc = (doc: Y.Doc): string => encodeRow(Y.encodeStateAsUpdate(doc))

/** The description as somebody saw it, from its history row and the small snapshot taken then. */
export function asSeen(history: string, snapshot: Uint8Array): Y.Doc {
  const seen = new Y.Doc()
  keepFormatting(textOf(seen))
  return Y.createDocFromSnapshot(loadDescription([history], { keepDeleted: true }), Y.decodeSnapshot(snapshot), seen)
}

/** What `asSeen` needs to show the description as it is in this history row. */
export const snapshotOf = (history: string): Uint8Array =>
  Y.encodeSnapshot(Y.snapshot(loadDescription([history], { keepDeleted: true })))

/**
 * The history row without the text that was already deleted at that snapshot. Where it stood is kept, so
 * later snapshots and late rows still fit. Text deleted since then stays.
 */
export function agedRow(history: string, snapshot: Uint8Array): string {
  mustLoad(history)
  const doc = loadDescription([history], { keepDeleted: true })
  const { ds } = Y.decodeSnapshot(snapshot)
  doc.transact((tr) => {
    // Yjs keeps text together that was deleted at different times, and would remove all of it.
    Y.iterateDeletedStructs(tr, ds, () => {})
    Y.tryGc(ds, doc.store, () => true)
  })
  return encodeDoc(doc)
}

/** Throws if it cannot be read. Loading skips such a row, and what is left would then replace the history. */
function mustLoad(history: string) {
  Y.applyUpdate(new Y.Doc(), decodeRow(history))
}

/**
 * What to store in place of the history row, or null, and the rows from people since then: the new history
 * row, the row for devices, the version of this moment, and what was lost. Without the old row for devices.
 */
export function compact(history: string | null, rows: string[]) {
  if (history !== null) mustLoad(history)
  const all = history === null ? rows : [history, ...rows]
  const whole = historyRow(all)
  return { history: whole, device: deviceRow([whole]), snapshot: snapshotOf(whole), lost: lostText(all) }
}
