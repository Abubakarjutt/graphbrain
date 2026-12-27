import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'

// Text that undo brings back is there once, however many people deleted it and undid that.
//
// Yjs cannot revive a deleted character. Its undo inserts a copy, and nothing says of what. So two
// people who undo make two copies. Here the undo also writes down, in the map `copies` of the same
// document, which characters a copy stands for. From that everybody works out the same one copy to
// keep, whatever order the rows arrive in, and drops the others from their own document. Nobody has to
// write anything for it, so it also holds for somebody who may only read.
//
// All copies of one character form a tree, whose root is the original. The one that
// stands first in the text is kept. The order of what is in the text never changes, so a new copy can
// only ever take the place of the one kept, and one that was dropped never has to come back.
//
// A new copy is put right before the one kept until then. So it beats that one, and the characters stay
// in the right order where people deleted overlapping pieces: the first copy of an earlier character is
// always before the first copy of a later one.
//
// The map is never emptied: an undo can arrive late from a device that was offline.
//
// This uses internals of Yjs, which is why its version is pinned. A new one must pass the tests first.

/**
 * Characters in a description that can be copies left by undo, over all its rows and years. Every one of
 * them takes memory wherever the description is opened. Each has to be sent as text by the row that marks
 * it, so it takes megabytes to get there. Beyond it the server refuses an undo that brings text back.
 */
export const MOST_COPIES = 1_000_000

type Id = { client: number; clock: number }
/** A character that is a copy, or was copied: its place in the lists of `Copies`. */
type Char = number
/** Clocks by client. */
export type Ids = Map<number, number[]>
type DeleteSet = ReturnType<typeof Y.createDeleteSet>
/** What an undo manager keeps for one step. */
export type UndoStep = { insertions: DeleteSet; deletions: DeleteSet; meta: Map<unknown, unknown> }
type Attributes = Record<string, unknown>

const structAt = (store: Y.Doc['store'], client: number, clock: number) => {
  const structs = store.clients.get(client)!
  return structs[Y.findIndexSS(structs, clock)]!
}
const itemAt = (store: Y.Doc['store'], client: number, clock: number) => structAt(store, client, clock) as Y.Item

/**
 * To call before any row is loaded, everywhere. After every row from somebody else Yjs removes formatting
 * that looks unneeded at that moment. With rows missing or in another order it removes other things, and
 * people see different words bold.
 */
export function keepFormatting(text: Y.Text): Y.Text {
  Object.defineProperty(text, '_hasFormatting', { get: () => false, set() {}, configurable: true })
  return text
}

/** What an entry of the map says, or null if no honest app wrote it. */
export function readCopy(key: string, value: unknown): (Id & { length: number; from: Id }) | null {
  const id = /^([0-9a-z]+)\.([0-9a-z]+)$/.exec(key)
  if (!id || !Array.isArray(value) || value.length !== 3) return null
  const [length, fromClient, fromClock] = value as number[]
  const [client, clock] = [parseInt(id[1]!, 36), parseInt(id[2]!, 36)]
  const numbers = [client, clock, length, fromClient, fromClock]
  if (!numbers.every((n) => Number.isSafeInteger(n) && n! >= 0) || !length) return null
  return { client, clock, length, from: { client: fromClient!, clock: fromClock! } }
}

export class Copies {
  /** By client and clock. */
  #chars = new Map<number, Map<number, Char>>()
  // One entry per character. A description can have a million, and as objects they would take four times
  // the memory. The characters of a tree are a ring, and each finds the root by going up.
  #client: number[] = []
  #clock: number[] = []
  #isCopy: boolean[] = []
  #up: Char[] = []
  #next: Char[] = []
  /** The copy to keep. Only right at the root. */
  #best: Char[] = []
  #read = new Set<string>()
  /** Characters in the entries read. */
  #copied = 0
  #text: Y.Text
  #doc: Y.Doc
  #map: Y.Map<unknown> // [length, client, clock]

  constructor(text: Y.Text) {
    this.#text = keepFormatting(text)
    this.#doc = text.doc!
    this.#map = this.#doc.getMap('copies')
  }

  #char(client: number, clock: number): Char {
    let clocks = this.#chars.get(client)
    if (!clocks) this.#chars.set(client, (clocks = new Map()))
    let char = clocks.get(clock)
    if (char === undefined) {
      char = this.#client.length
      clocks.set(clock, char)
      this.#client.push(client)
      this.#clock.push(clock)
      this.#isCopy.push(false)
      for (const list of [this.#up, this.#next, this.#best]) list.push(char)
    }
    return char
  }
  #find({ client, clock }: Id): Char | undefined {
    return this.#chars.get(client)?.get(clock)
  }
  #idOf(char: Char): Id {
    return { client: this.#client[char]!, clock: this.#clock[char]! }
  }
  #isAlive(char: Char): boolean {
    return !structAt(this.#doc.store, this.#client[char]!, this.#clock[char]!).deleted
  }
  #rootOf(char: Char): Char {
    const up = this.#up
    while (up[char] !== char) char = up[char] = up[up[char]!]!
    return char
  }
  #keptOf(char: Char): Char {
    return this.#best[this.#rootOf(char)]!
  }
  *#treeOf(char: Char): Generator<Char> {
    let next = char
    do {
      yield next
      next = this.#next[next]!
    } while (next !== char)
  }

  /** Reads what is new in the map. Gives the new copies. */
  #update(): Char[] {
    const { store } = this.#doc
    const news: NonNullable<ReturnType<typeof readCopy>>[] = []
    for (const [key, value] of this.#map.entries()) {
      if (this.#read.has(key)) continue
      const copy = readCopy(key, value)
      if (!copy) continue
      const { client, clock, length, from } = copy
      // Rows can arrive before the ones they build on. Then it is read when those are there.
      if (Y.getState(store, client) < clock + length || Y.getState(store, from.client) < from.clock + length) continue
      this.#read.add(key)
      // The server lets no row past this. If one is stored anyway, the description still has to open.
      if (this.#copied + length > MOST_COPIES) continue
      this.#copied += length
      news.push(copy)
    }
    if (!news.length) return []

    const place = new Map<unknown, number>()
    for (let item = this.#text._start; item; item = item.right) place.set(item, place.size)
    const placeOf = (char: Char) => place.get(structAt(store, this.#client[char]!, this.#clock[char]!)) ?? Infinity
    const compare = (a: Char, b: Char) =>
      placeOf(a) - placeOf(b) || this.#client[a]! - this.#client[b]! || this.#clock[a]! - this.#clock[b]!
    const touched: Char[] = []
    for (const { client, clock, length, from } of news) {
      for (let i = 0; i < length; i++) {
        const char = this.#char(client, clock + i)
        const source = this.#char(from.client, from.clock + i)
        const root = this.#rootOf(source)
        if (this.#isCopy[char] || root === char) continue // no honest app writes this
        this.#isCopy[char] = true
        const [best, other] = [this.#best[root]!, this.#best[char]!]
        if (compare(other, best) < 0) this.#best[root] = other
        this.#up[char] = root
        // Two rings become one.
        const next = this.#next[char]!
        this.#next[char] = this.#next[root]!
        this.#next[root] = next
        touched.push(char)
      }
    }
    return touched
  }

  /** What to drop: every copy, and original, that is not the one kept. */
  #surplus(touched: Char[]): Ids {
    const seen = new Set<Char>()
    const out: Ids = new Map()
    for (const char of touched) {
      const kept = this.#keptOf(char)
      if (seen.has(kept)) continue
      seen.add(kept)
      for (const other of this.#treeOf(kept)) if (other !== kept && this.#isAlive(other)) add(out, this.#idOf(other))
    }
    return out
  }
  /** Drops surplus copies. Call it after new rows, in their transaction. `origin` marks it as nothing to send. */
  settle(origin: unknown) {
    const surplus = this.#surplus(this.#update())
    if (surplus.size) Y.applyUpdate(this.#doc, deletion(surplus), origin)
  }

  // --- undo ---------------------------------------------------------------------
  /**
   * Before a step is undone. What somebody else has already brought back is not copied again, and what
   * this step inserted is also found if another copy of it is the one that was kept.
   */
  prepare(step: UndoStep) {
    const insertions: Ids = new Map()
    const going = new Set<Char>()
    for (const id of idsOf(step.insertions)) {
      const char = this.#find(id)
      if (char === undefined) continue
      const kept = this.#keptOf(char)
      if (kept !== char && this.#isAlive(kept)) add(insertions, this.#idOf(kept))
      going.add(kept)
    }
    if (insertions.size) step.insertions = Y.mergeDeleteSets([step.insertions, deleteSet(insertions)])
    // One step can have deleted a character and, after somebody brought it back, its copy too.
    const once = new Map<Char, Char>()
    for (const id of idsOf(step.deletions)) {
      const char = this.#find(id)
      if (char === undefined) continue
      const kept = this.#keptOf(char)
      if (char === kept || !once.has(kept)) once.set(kept, char)
    }
    const deletions: Ids = new Map()
    this.#doc.transact(
      (tr) =>
        Y.iterateDeletedStructs(tr, step.deletions, (item) => {
          // Line attributes are undone by the binding itself.
          if (item instanceof Y.Item && item.parent !== this.#text) return
          const { client, clock } = item.id
          for (let i = 0; i < item.length; i++) {
            const id = { client, clock: clock + i }
            const char = item instanceof Y.Item && item.countable ? this.#find(id) : undefined
            const kept = char === undefined ? undefined : this.#keptOf(char)
            if (kept === undefined || (once.get(kept) === char && (going.has(kept) || !this.#isAlive(kept)))) add(deletions, id)
          }
        }),
      'prepare',
    )
    step.deletions = deleteSet(deletions)
  }

  /**
   * After it, in the same transaction: puts the new characters where they belong, and writes down what
   * they are copies of. `since` is this person's clock before the undo.
   */
  record(tr: Y.Transaction, step: UndoStep, since: number) {
    const { store, clientID: me } = this.#doc
    const news: { clock: number; length: number; from: Id; moved: boolean }[] = []
    Y.iterateDeletedStructs(tr, step.deletions, (item) => {
      if (!(item instanceof Y.Item) || item.parent !== this.#text || !item.countable) return
      const { redone, id } = item
      if (redone?.client !== me || redone.clock < since) return
      const fromAt = (i: number): Id => {
        const own = { client: id.client, clock: id.clock + i }
        const char = this.#find(own)
        return char === undefined ? own : this.#idOf(this.#keptOf(char))
      }
      for (let i = 0, end; i < item.length; i = end) {
        const first = fromAt(i)
        for (end = i + 1; end < item.length; end++) {
          const next = fromAt(end)
          if (next.client !== first.client || next.clock !== first.clock + end - i) break
        }
        const from = { client: first.client, clock: first.clock }
        const moved = first.client !== id.client || first.clock !== id.clock + i
        news.push({ clock: redone.clock + i, length: end - i, from, moved })
      }
    })
    for (const { clock, length, from, moved } of news) {
      if (!moved) {
        this.#write(clock, length, from)
        continue
      }
      // Yjs put it before the character this person had deleted. Somebody brought that back meanwhile, and
      // it was deleted again: then it belongs before that last copy, of which this document may not have
      // the text.
      for (let i = 0; i < length;) {
        const right = Y.getItemCleanStart(tr, Y.createID(from.client, from.clock + i))
        const size = Math.min(length - i, right.length)
        Y.getItemCleanStart(tr, Y.createID(me, clock + i))
        const wrong = Y.getItemCleanEnd(tr, store, Y.createID(me, clock + i + size - 1)) as Y.Item
        const wanted = attributesAt(this.#text, wrong)
        const { left } = right
        const id = Y.createID(me, Y.getState(store, me))
        const content = itemAt(store, me, clock + i).content.copy()
        const item = new Y.Item(id, left, left && left.lastId, right, right.id, this.#text, null, content)
        item.integrate(tr, 0)
        itemAt(store, me, clock + i).delete(tr)
        this.#write(id.clock, item.length, { client: from.client, clock: from.clock + i })
        const change = changeOf(attributesAt(this.#text, item), wanted)
        if (Object.keys(change).length) {
          this.#text._searchMarker = []
          this.#text.format(indexOf(item), item.length, change)
        }
        i += item.length
      }
    }
    this.#text._searchMarker = [] // Yjs's own shortcuts to places in the text, which moved
    this.#update()
  }
  #write(clock: number, length: number, from: Id) {
    this.#map.set(`${this.#doc.clientID.toString(36)}.${clock.toString(36)}`, [length, from.client, from.clock])
  }
}

/** The formatting that is on where an item is. */
function attributesAt(text: Y.Text, item: Y.Item): Attributes {
  const out: Attributes = {}
  for (let i = text._start; i && i !== item; i = i.right) {
    if (i.deleted || !(i.content instanceof Y.ContentFormat)) continue
    const { key, value } = i.content as unknown as { key: string; value: unknown }
    if (value === null) delete out[key]
    else out[key] = value
  }
  return out
}
/** What to set to get from some formatting to other formatting. */
export function changeOf(from: Attributes, to: Attributes): Attributes {
  const gone = Object.keys(from).filter((key) => !(key in to))
  const set = Object.entries(to).filter(([key, value]) => JSON.stringify(from[key]) !== JSON.stringify(value))
  return Object.fromEntries([...gone.map((key) => [key, null]), ...set])
}
function indexOf(item: Y.Item): number {
  let n = 0
  for (let i = item.left; i; i = i.left) if (!i.deleted && i.countable) n += i.length
  return n
}

function add(ids: Ids, { client, clock }: Id) {
  if (!ids.has(client)) ids.set(client, [])
  ids.get(client)!.push(clock)
}
function* idsOf(set: DeleteSet): Generator<Id> {
  for (const [client, ranges] of set.clients)
    for (const { clock, len } of ranges) for (let i = 0; i < len; i++) yield { client, clock: clock + i }
}
function rangesOf(clocks: number[]): { clock: number; len: number }[] {
  const out: { clock: number; len: number }[] = []
  for (const clock of [...new Set(clocks)].sort((a, b) => a - b)) {
    const last = out.at(-1)
    if (last && last.clock + last.len === clock) last.len++
    else out.push({ clock, len: 1 })
  }
  return out
}
function deleteSet(ids: Ids): DeleteSet {
  const set = Y.createDeleteSet()
  for (const [client, clocks] of ids) set.clients.set(client, rangesOf(clocks))
  return set
}
/** A Yjs update (version 1) that only deletes. */
function deletion(ids: Ids): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0) // no new characters
  encoding.writeVarUint(encoder, ids.size)
  for (const [client, clocks] of ids) {
    const ranges = rangesOf(clocks)
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, ranges.length)
    for (const { clock, len } of ranges) {
      encoding.writeVarUint(encoder, clock)
      encoding.writeVarUint(encoder, len)
    }
  }
  return encoding.toUint8Array(encoder)
}
