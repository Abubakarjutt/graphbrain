import * as Y from 'yjs'
import { readCopy } from './copies'
import { loadRows } from './lines'
import { decodeRow, encodeRow } from './rows'

/**
 * `known`: the server has this very row, so there is nothing to store.
 * `misses`: it builds on a row that is not there, so Yjs would keep it waiting and nobody would see it.
 */
export type Fit = 'fits' | 'known' | 'misses' | 'invalid'

/** The author is null for the row that replaces many. */
export type StoredRow = { data: string; author: string | null }

/**
 * Characters that one row can add, delete, and mark as copies. Far more than anybody types between two
 * rows. A few bytes can claim any number, and history goes through them one by one.
 */
const MOST = 1_000_000

const total = (lengths: number[]) => lengths.reduce((sum, length) => sum + length, 0)

/**
 * Says of new rows, one after the other, whether they fit behind the stored ones. Yjs itself takes what
 * no honest app sends, and then fails when it merges the rows.
 */
export class Incoming {
  #doc: Y.Doc
  #rows = new Set<string>()
  /** Who wrote first under a Yjs client id. Each open description has its own. */
  #owners = new Map<number, string>()
  #copies: Map<string, unknown>

  /** The oldest row first. */
  constructor(rows: StoredRow[]) {
    for (const { data, author } of rows) {
      this.#rows.add(data)
      if (author === null) continue
      try {
        this.#own(Y.decodeUpdate(decodeRow(data)).structs, author)
      } catch {
        // Loading leaves it out too.
      }
    }
    this.#doc = loadRows(rows.map((row) => row.data), false)
    // Rows that wait already say nothing about the next one.
    this.#doc.store.pendingStructs = null
    this.#doc.store.pendingDs = null
    // Nor do entries that make no sense, which loading skips.
    this.#copies = new Map(this.#doc.getMap('copies').entries())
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
      this.#own(structs, author)
    } catch {
      return 'invalid'
    }
    this.#rows.add(row)
    return this.#newCopies()
  }

  /** Under each client id a row goes on exactly where the server's text ends. */
  #follows(structs: ReturnType<typeof Y.decodeUpdate>['structs'], author: string): Fit {
    let last = Infinity
    let clock = 0
    let missing = false
    for (const { id, length, constructor } of structs) {
      if (id.client !== last) {
        // Yjs writes the highest first, and relies on it when it merges.
        if (id.client > last) return 'invalid'
        if ((this.#owners.get(id.client) ?? author) !== author) return 'invalid'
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

  #own(structs: ReturnType<typeof Y.decodeUpdate>['structs'], author: string) {
    for (const { client } of structs.map(({ id }) => id)) {
      if (!this.#owners.has(client)) this.#owners.set(client, author)
    }
  }

  /** Whether the entries that were added to the map of copies make sense. */
  #newCopies(): Fit {
    const { store } = this.#doc
    let length = 0
    for (const [key, value] of this.#doc.getMap('copies').entries()) {
      if (this.#copies.has(key) && this.#copies.get(key) === value) continue
      this.#copies.set(key, value)
      const copy = readCopy(key, value)
      if (!copy) return 'invalid'
      length += copy.length
      if (length > MOST) return 'invalid'
      for (const { client, clock } of [copy, copy.from]) {
        if (Y.getState(store, client) < clock + copy.length) return 'misses'
      }
    }
    return 'fits'
  }
}
