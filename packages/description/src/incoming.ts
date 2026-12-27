import * as Y from 'yjs'
import { loadRows } from './lines'
import { decodeRow, encodeRow } from './rows'

/** `misses`: it builds on a row that is not there, so Yjs would keep it waiting and nobody would see it. */
export type Fit = 'fits' | 'misses' | 'invalid'

/**
 * Characters that one row can add, and that it can delete. Far more than anybody types between two
 * rows. A few bytes can claim any number, and history goes through them one by one.
 */
const MOST = 1_000_000

/** Says of new rows, one after the other, whether they fit behind the rows of a description. */
export class Incoming {
  #doc: Y.Doc

  constructor(rows: string[]) {
    try {
      this.#doc = loadRows(rows, false)
    } catch {
      // Somebody stored a row past the write API. That must not stop everybody else.
      this.#doc = loadRows(rows.filter(isReadable), false)
    }
    // Rows that wait already say nothing about the next one.
    this.#doc.store.pendingStructs = null
    this.#doc.store.pendingDs = null
  }

  /** Adds the row. After anything but `fits` this can no longer be used. */
  take(row: string): Fit {
    try {
      const update = decodeRow(row)
      // Decoding skips what is not base64.
      if (encodeRow(update) !== row || !isPlausible(update)) return 'invalid'
      Y.applyUpdate(this.#doc, update)
    } catch {
      return 'invalid'
    }
    const { pendingStructs, pendingDs } = this.#doc.store
    return pendingStructs || pendingDs ? 'misses' : 'fits'
  }
}

function isReadable(row: string): boolean {
  try {
    loadRows([row], false)
    return true
  } catch {
    return false
  }
}

function isPlausible(update: Uint8Array): boolean {
  const { structs, ds } = Y.decodeUpdate(update)
  const total = (lengths: number[]) => lengths.reduce((sum, length) => sum + length, 0)
  return (
    total(structs.filter((struct) => !(struct instanceof Y.Skip)).map(({ length }) => length)) <= MOST &&
    total([...ds.clients.values()].flat().map(({ len }) => len)) <= MOST
  )
}
