import * as Y from 'yjs'
import { readCopy } from './copies'
import { loadRows, textOf } from './lines'
import { decodeRow, encodeRow } from './rows'

/**
 * `known`: the server has this very row, so there is nothing to store.
 * `misses`: it builds on a row that is not there, so Yjs would keep it waiting and nobody would see it.
 */
export type Fit = 'fits' | 'known' | 'misses' | 'invalid'

/** The author is null for the row that replaces many. */
export type StoredRow = { data: string; author: string | null }

/** The Yjs client ids under which this row brings something new. None if it cannot be read. */
export function clientsIn(row: string): number[] {
  try {
    return [...new Set(Y.decodeUpdate(decodeRow(row)).structs.map(({ id }) => id.client))]
  } catch {
    return [] // Loading leaves it out too.
  }
}

/** Characters that one row can add or delete. Far more than anybody types between two rows. */
const MOST = 1_000_000

/**
 * Characters in a description that can be copies left by undo, over all its rows and years. Every one of
 * them takes memory wherever the description is opened. Each has to be sent as text by the row that marks
 * it, so it takes megabytes to get there. Beyond it only an undo that brings text back is refused.
 */
export const MOST_COPIES = 1_000_000

type Structs = ReturnType<typeof Y.decodeUpdate>['structs']

const total = (lengths: number[]) => lengths.reduce((sum, length) => sum + length, 0)

/**
 * Says of new rows, one after the other, whether they fit behind the stored ones. Yjs itself takes what
 * no honest app sends, and then fails when it merges the rows.
 */
export class Incoming {
  #doc: Y.Doc
  #rows = new Set<string>()
  /** Who wrote first under a Yjs client id. Each open description has its own. Null: nobody. */
  #owners: Map<number, string | null>
  #copies: Map<string, unknown>
  #copied = 0

  /**
   * The oldest row first. `owners`: whose the client ids in the row without an author are. With that
   * list nobody can go on under an id that is missing from it.
   */
  constructor(rows: StoredRow[], owners?: Iterable<[client: number, author: string]>) {
    this.#owners = new Map(owners)
    for (const { data, author } of rows) {
      this.#rows.add(data)
      if (author !== null || owners) this.#own(clientsIn(data), author)
    }
    this.#doc = loadRows(rows.map((row) => row.data), false)
    // Rows that wait already say nothing about the next one.
    this.#doc.store.pendingStructs = null
    this.#doc.store.pendingDs = null
    // Nor do entries that make no sense, which loading skips.
    this.#copies = new Map(this.#doc.getMap('copies').entries())
    for (const [key, value] of this.#copies) this.#copied += readCopy(key, value)?.length ?? 0
  }

  /** Adds the row. After `misses` or `invalid` this can no longer be used. */
  take(row: string, author: string): Fit {
    if (this.#rows.has(row)) return 'known'
    try {
      const update = decodeRow(row)
      // Decoding skips what is not base64.
      if (encodeRow(update) !== row) return 'invalid'
      const { structs, ds } = Y.decodeUpdate(update)
      if (total([...ds.clients.values()].flat().map(({ len }) => len)) > MOST) return 'invalid'
      const fit = this.#follows(structs, author)
      if (fit !== 'fits') return fit
      Y.applyUpdate(this.#doc, update)
      const { pendingStructs, pendingDs } = this.#doc.store
      if (pendingStructs || pendingDs) return 'misses'
      if (!this.#isText(structs)) return 'invalid'
      this.#own(structs.map(({ id }) => id.client), author)
      this.#rows.add(row)
      return this.#newCopies(structs)
    } catch {
      return 'invalid'
    }
  }

  /** Under each client id a row goes on exactly where the server's text ends. */
  #follows(structs: Structs, author: string): Fit {
    let last = Infinity
    let clock = 0
    let missing = false
    for (const { id, length, constructor } of structs) {
      if (id.client !== last) {
        // Yjs writes the highest first, and relies on it when it merges.
        if (id.client > last) return 'invalid'
        if (this.#owners.has(id.client) && this.#owners.get(id.client) !== author) return 'invalid'
        last = id.client
        clock = Y.getState(this.#doc.store, last)
      }
      if (length < 1 || id.clock < clock) return 'invalid'
      if (id.clock > clock || constructor === Y.Skip) missing = true
      clock = id.clock + length
    }
    if (total(structs.map(({ length }) => length)) > MOST) return 'invalid'
    return missing ? 'misses' : 'fits'
  }

  #own(clients: number[], author: string | null) {
    for (const client of clients) {
      if (!this.#owners.has(client)) this.#owners.set(client, author)
    }
  }

  /**
   * The text of a description has only letters, and objects of one character. Yjs also counts other
   * things in its length but leaves them out when it is read, so edits would land in the wrong place.
   */
  #isText(structs: Structs): boolean {
    const { store } = this.#doc
    return structs.every((struct) => {
      if (!('content' in struct) || !struct.content.isCountable()) return true
      if (struct.content instanceof Y.ContentString || struct.content instanceof Y.ContentEmbed) return true
      const { client, clock } = struct.id
      const items = store.clients.get(client)!
      const item = items[Y.findIndexSS(items, clock)]!
      return !(item instanceof Y.Item) || item.parent !== textOf(this.#doc) || item.parentSub !== null
    })
  }

  /** Whether the entries that a row adds to the map of copies make sense. */
  #newCopies(structs: Structs): Fit {
    const { store } = this.#doc
    let length = 0
    for (const [key, value] of this.#doc.getMap('copies').entries()) {
      if (this.#copies.has(key) && this.#copies.get(key) === value) continue
      this.#copies.set(key, value)
      const copy = readCopy(key, value)
      if (!copy) return 'invalid'
      length += copy.length
      for (const { client, clock } of [copy, copy.from]) {
        if (Y.getState(store, client) < clock + copy.length) return 'misses'
      }
    }
    if (!length) return 'fits'
    // An undo sends the text it brings back along with what it copies.
    const text = structs.filter(
      (struct) =>
        'content' in struct &&
        (struct.content instanceof Y.ContentString || struct.content instanceof Y.ContentEmbed),
    )
    this.#copied += length
    return length <= total(text.map((struct) => struct.length)) && this.#copied <= MOST_COPIES ? 'fits' : 'invalid'
  }
}
