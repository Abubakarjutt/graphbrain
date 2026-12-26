// Finding text again in the rows of a description, however they were compacted.
import { Y, decode, encode } from './client.mjs'
import { Copies, deletion, keepFormatting } from './copies.mjs'
import { isMention, mentionText } from './objects.mjs'

/**
 * All rows in one go. Loaded one by one, Yjs tidies up formatting in between, by deleting marks that
 * look unneeded at that moment, and a word could lose its bold in the compacted row.
 */
const rawDoc = (rows, options) => {
  const doc = new Y.Doc(options)
  keepFormatting(doc.getText('lines'))
  Y.applyUpdate(doc, Y.mergeUpdates(rows.map(decode)))
  return doc
}
const load = (rows, options) => {
  const doc = rawDoc(rows, options)
  // Surplus copies that several undos left (copies.mjs). Every editor drops them by itself; written into
  // the compacted row, others that read it need not know about them.
  const surplus = Copies.surplus(doc)
  if (surplus.size) Y.applyUpdate(doc, deletion(surplus))
  return doc
}
/** A document that keeps the text of what was deleted. Never use the app's normal one for history. */
export const historyDoc = (rows) => load(rows, { gc: false })

export const compact = {
  /** The rows as they are, in one. Drops nothing, and still says which deletions somebody made. */
  merge: (rows) => encode(Y.mergeUpdates(rows.map(decode))),
  /** Loaded and written again with deleted text kept. */
  keep: (rows) => encode(Y.encodeStateAsUpdate(historyDoc(rows))),
  /** Loaded and written again as Yjs does by default: deleted text is dropped. */
  drop: (rows) => encode(Y.encodeStateAsUpdate(load(rows))),
}

const mark = (map, client, clock, length, value) => { for (let i = 0; i < length; i++) map.set(`${client}:${clock + i}`, value?.(i) ?? true) }

/** What a piece of the text says: letters, or a mention, which is one character. */
const says = ({ content }, i) => (content instanceof Y.ContentString ? content.str[i] : content instanceof Y.ContentEmbed && isMention(content.embed) ? mentionText(content.embed) : null)

/** Every character in the rows, by the id Yjs gave it, and every id that a row says was deleted. */
function read(rows) {
  const [typed, deleted] = [new Map(), new Map()]
  for (const row of rows) {
    const { structs, ds } = Y.decodeUpdate(decode(row))
    for (const s of structs) if (says(s, 0) !== null) mark(typed, s.id.client, s.id.clock, s.length, (i) => says(s, i))
    for (const [client, ranges] of ds.clients) for (const { clock, len } of ranges) mark(deleted, client, clock, len)
  }
  return { typed, deleted }
}
function runs(ids, typed) {
  const order = [...ids].map((id) => id.split(':').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out = []
  for (const [client, clock] of order) {
    const last = out.at(-1)
    const ch = typed.get(`${client}:${clock}`)
    if (last?.client === client && last.clock + last.length === clock) { last.text += ch; last.length++ }
    else out.push({ client, clock, length: 1, text: ch })
  }
  return out
}

/** All text ever typed, deleted or not. */
export const everTyped = (rows) => { const { typed } = read(rows); return runs(typed.keys(), typed).map((r) => r.text) }

/**
 * Text that is not in the document although nobody deleted it. When an editor replaces a line by a
 * copy, its row names what it deleted, so text it had not seen yet disappears without being named.
 */
export function lost(rows) {
  const { typed, deleted } = read(rows)
  const doc = historyDoc(rows)
  const visible = new Map()
  for (const [client, structs] of doc.store.clients)
    for (const s of structs) if (!s.deleted && says(s, 0) !== null) mark(visible, client, s.id.clock, s.length)
  const surplus = new Map([...Copies.surplus(rawDoc(rows, { gc: false }))].map(([client, clocks]) => [client, new Set(clocks)]))
  const gone = [...typed.keys()].filter((id) => !visible.has(id) && !deleted.has(id) && !surplus.get(Number(id.split(':')[0]))?.has(Number(id.split(':')[1])))
  return runs(gone, typed).map((run) => {
    // The line it was typed in, as far as history still has it.
    const item = doc.store.clients.get(run.client)?.find((s) => s.id.clock <= run.clock && run.clock < s.id.clock + s.length)
    let line = ''
    for (let i = item?.parent?._start; i; i = i.right) if (i.content instanceof Y.ContentString) line += i.content.str; else if (i.content instanceof Y.ContentEmbed) line += says(i, 0) ?? '\n'
    return { ...run, line: line || null }
  })
}

/** The document as somebody saw it, from history and the small snapshot taken when they wrote. */
export const asSeen = (rows, snapshot) => Y.createDocFromSnapshot(historyDoc(rows), Y.decodeSnapshot(snapshot))
