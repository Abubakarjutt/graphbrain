// Text that undo brings back is there once, however many people deleted it and undid that.
//
// Yjs cannot revive a deleted character. Its undo inserts a copy, and nothing says of what. So two
// people who undo make two copies. Here the undo also writes down, in the map `copies` of the same
// document, which characters a copy stands for. From that everybody works out the same one copy to
// keep, whatever order the rows arrive in, and drops the others from their own document. Nobody has to
// write anything for it, so it also holds for somebody who may only read.
//
// All copies of one character form a tree: a copy hangs under what it was copied from. The one that
// stands first in the text is kept. The order of what is in the text never changes, so a new copy can only
// ever take the place of the one kept, and one that was dropped never has to come back.
//
// A new copy is put right before the one kept until then. So it beats that one, and the characters stay in
// the right order where people deleted overlapping pieces: the first copy of an earlier character is
// always before the first copy of a later one.
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'

const at = (store, client, clock) => { const structs = store.clients.get(client); return structs[Y.findIndexSS(structs, clock)] }

/**
 * To call before any row is loaded. After every row from somebody else Yjs removes formatting that looks
 * unneeded at that moment. With rows missing or in another order it removes other things, and people see
 * different words bold.
 */
export function keepFormatting(ytext) {
  Object.defineProperty(ytext, '_hasFormatting', { get: () => false, set() {}, configurable: true })
  return ytext
}

export class Copies {
  nodes = new Map() // client -> clock -> { client, clock, from, copies, best }, `best` only at the root
  read = new Set()

  constructor(ytext) {
    this.ytext = ytext
    this.doc = ytext.doc
    this.map = ytext.doc.getMap('copies')
    keepFormatting(ytext)
  }
  #node(client, clock) {
    let clocks = this.nodes.get(client)
    if (!clocks) this.nodes.set(client, clocks = new Map())
    let node = clocks.get(clock)
    if (!node) clocks.set(clock, node = { client, clock, from: null, copies: [] })
    return node
  }
  find(client, clock) { return this.nodes.get(client)?.get(clock) }
  static kept(node) {
    while (node.from) node = node.from
    return node.best ?? node
  }
  static *all(node) {
    while (node.from) node = node.from
    const left = [node]
    while (left.length) { const next = left.pop(); yield next; left.push(...next.copies) }
  }
  alive({ client, clock }) { return !at(this.ytext.doc.store, client, clock).deleted }

  /** Reads what is new in the map. Gives the characters that have a new copy, one node of each. */
  #update() {
    const { store } = this.ytext.doc
    const touched = []
    for (const [key, value] of this.map.entries()) {
      if (this.read.has(key)) continue
      const [client, clock] = key.split('.').map((n) => parseInt(n, 36))
      const [length, fromClient, fromClock] = value
      // Rows can arrive before the ones they build on. Then it is read when those are there.
      if (Y.getState(store, client) < clock + length || Y.getState(store, fromClient) < fromClock + length) continue
      this.read.add(key)
      for (let i = 0; i < length; i++) {
        const [node, from] = [this.#node(client, clock + i), this.#node(fromClient, fromClock + i)]
        let up = from
        while (up && up !== node) up = up.from
        if (node.from || up) continue // no honest app writes this
        node.from = from
        from.copies.push(node)
        touched.push(node)
      }
    }
    if (!touched.length) return touched
    const place = new Map()
    for (let item = this.ytext._start; item; item = item.right) place.set(item, place.size)
    const before = (a, b) => { const [x, y] = [a, b].map((n) => place.get(at(store, n.client, n.clock))); return x === y ? a.clock < b.clock : x < y }
    const roots = new Set(touched.map((node) => { while (node.from) node = node.from; return node }))
    for (const root of roots) root.best = [...Copies.all(root)].reduce((a, b) => (before(b, a) ? b : a))
    return touched
  }

  /** The ids to drop: every copy, and original, that is not the one kept. */
  #surplus(touched) {
    const seen = new Set(), out = new Map()
    for (const node of touched) {
      const kept = Copies.kept(node)
      if (seen.has(kept)) continue
      seen.add(kept)
      for (const other of Copies.all(kept)) if (other !== kept && this.alive(other)) {
        if (!out.has(other.client)) out.set(other.client, [])
        out.get(other.client).push(other.clock)
      }
    }
    return out
  }
  /** Inside the transaction that brought new rows in. `origin` marks it as nothing to send. */
  settle(origin) {
    const out = this.#surplus(this.#update())
    if (out.size) Y.applyUpdate(this.ytext.doc, deletion(out), origin)
  }

  // --- undo ---------------------------------------------------------------------
  /**
   * Before a step is undone. What somebody else has already brought back is not copied again, and what
   * this step inserted is also found if another copy of it is the one that was kept.
   */
  prepare(step) {
    const { doc } = this.ytext
    const { store } = doc
    const text = (item) => item instanceof Y.Item && item.parent === this.ytext && item.countable
    const insertions = new Map()
    const add = (map, client, clock) => { if (!map.has(client)) map.set(client, []); map.get(client).push(clock) }
    const going = new Set()
    for (const [client, clock] of ids(step.insertions)) {
      const node = this.find(client, clock)
      if (!node) continue
      const kept = Copies.kept(node)
      if (kept !== node && this.alive(kept)) add(insertions, kept.client, kept.clock)
      going.add(kept)
    }
    if (insertions.size) step.insertions = Y.mergeDeleteSets([step.insertions, deleteSet(insertions)])
    // One step can have deleted a character and, after somebody brought it back, its copy too.
    const once = new Map()
    for (const [client, clock] of ids(step.deletions)) {
      const node = this.find(client, clock)
      if (!node) continue
      const kept = Copies.kept(node)
      if (node === kept || !once.has(kept)) once.set(kept, node)
    }
    const deletions = new Map()
    doc.transact((tr) => Y.iterateDeletedStructs(tr, step.deletions, (item) => {
      // Line attributes are undone by the binding itself.
      if (item instanceof Y.Item && item.parent !== this.ytext) return
      for (let i = 0; i < item.length; i++) {
        const node = text(item) && this.find(item.id.client, item.id.clock + i)
        const kept = node && Copies.kept(node)
        if (!kept || (once.get(kept) === node && (going.has(kept) || !this.alive(kept)))) add(deletions, item.id.client, item.id.clock + i)
      }
    }), 'prepare')
    step.deletions = deleteSet(deletions)
  }
  /** After it, in the same transaction: puts the new characters where they belong, and writes down what they are copies of. */
  record(tr, step, since) {
    const { doc, ytext } = this
    const me = doc.clientID
    const news = []
    Y.iterateDeletedStructs(tr, step.deletions, (item) => {
      if (!(item instanceof Y.Item) || item.parent !== ytext || !item.countable) return
      if (item.redone?.client !== me || item.redone.clock < since) return
      const from = (i) => { const node = this.find(item.id.client, item.id.clock + i); return node ? Copies.kept(node) : { client: item.id.client, clock: item.id.clock + i } }
      for (let i = 0, end; i < item.length; i = end) {
        const first = from(i)
        for (end = i + 1; end < item.length; end++) { const next = from(end); if (next.client !== first.client || next.clock !== first.clock + end - i) break }
        news.push({ clock: item.redone.clock + i, length: end - i, from: first, moved: first.client !== item.id.client || first.clock !== item.id.clock + i })
      }
    })
    for (const { clock, length, from, moved } of news) {
      // Yjs put it before the character this person had deleted. Somebody brought that back meanwhile, and
      // it was deleted again: then it belongs before that last copy, of which this document may not have the text.
      for (let i = 0; moved && i < length;) {
        const right = Y.getItemCleanStart(tr, Y.createID(from.client, from.clock + i))
        const size = Math.min(length - i, right.length)
        Y.getItemCleanStart(tr, Y.createID(me, clock + i))
        const wrong = Y.getItemCleanEnd(tr, doc.store, Y.createID(me, clock + i + size - 1))
        const attributes = attributesAt(ytext, wrong)
        const id = Y.createID(me, Y.getState(doc.store, me))
        const { left } = right
        const item = new Y.Item(id, left, left && left.lastId, right, right.id, ytext, null, at(doc.store, me, clock + i).content.copy())
        item.integrate(tr, 0)
        at(doc.store, me, clock + i).delete(tr)
        this.#write(id.clock, item.length, { client: from.client, clock: from.clock + i })
        const now = attributesAt(ytext, item)
        const change = Object.fromEntries([...Object.keys(now).filter((key) => !(key in attributes)).map((key) => [key, null]), ...Object.entries(attributes).filter(([key, value]) => JSON.stringify(now[key]) !== JSON.stringify(value))])
        if (Object.keys(change).length) { ytext._searchMarker = []; ytext.format(indexOf(item), item.length, change) }
        i += item.length
      }
      if (!moved) this.#write(clock, length, from)
    }
    ytext._searchMarker = []
    this.#update()
  }
  #write(clock, length, from) { this.map.set(`${this.doc.clientID.toString(36)}.${clock.toString(36)}`, [length, from.client, from.clock]) }

  /** For the server: the ids of a document that are surplus, though nobody deleted them. */
  static surplus(doc, name = 'lines') {
    const copies = new Copies(doc.getText(name))
    return copies.#surplus(copies.#update())
  }
}

/** The formatting that is on where an item is. */
function attributesAt(ytext, item) {
  const out = {}
  for (let i = ytext._start; i && i !== item; i = i.right)
    if (!i.deleted && i.content instanceof Y.ContentFormat) { if (i.content.value === null) delete out[i.content.key]; else out[i.content.key] = i.content.value }
  return out
}
function indexOf(item) { let n = 0; for (let i = item.left; i; i = i.left) if (!i.deleted && i.countable) n += i.length; return n }

function* ids(ds) { for (const [client, ranges] of ds.clients) for (const { clock, len } of ranges) for (let i = 0; i < len; i++) yield [client, clock + i] }
function ranges(clocks) {
  const out = []
  for (const clock of [...new Set(clocks)].sort((a, b) => a - b))
    if (out.length && out.at(-1).clock + out.at(-1).len === clock) out.at(-1).len++
    else out.push({ clock, len: 1 })
  return out
}
function deleteSet(map) {
  const ds = Y.createDeleteSet()
  for (const [client, clocks] of map) ds.clients.set(client, ranges(clocks))
  return ds
}
/** A Yjs update (version 1) that only deletes. */
export function deletion(map) {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0) // no new characters
  encoding.writeVarUint(encoder, map.size)
  for (const [client, clocks] of map) {
    const list = ranges(clocks)
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, list.length)
    for (const { clock, len } of list) { encoding.writeVarUint(encoder, clock); encoding.writeVarUint(encoder, len) }
  }
  return encoding.toUint8Array(encoder)
}
