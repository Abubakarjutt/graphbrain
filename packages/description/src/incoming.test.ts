import * as encoding from 'lib0/encoding'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { deviceRow, encodeRow, Incoming, keepFormatting, textOf } from '.'

/** A device that writes a row for every edit. */
function device(rows: string[] = []) {
  const doc = new Y.Doc()
  const text = keepFormatting(textOf(doc))
  const own: string[] = []
  const receive = (row: string) => Y.applyUpdate(doc, Buffer.from(row, 'base64'), 'row')
  rows.forEach(receive)
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'row') own.push(encodeRow(update))
  })
  /** Makes one edit and gives its row. */
  const edit = (change: (text: Y.Text) => void) => {
    doc.transact(() => change(text))
    return own.at(-1)!
  }
  return { edit, receive, doc }
}

/** An update without text: pieces of nothing by client 7, and what it deletes. */
function crafted(lengths: number[], deletions: [client: number, clock: number, length: number][] = []) {
  const out = encoding.createEncoder()
  const write = (n: number) => encoding.writeVarUint(out, n)
  write(lengths.length ? 1 : 0)
  if (lengths.length) {
    ;[lengths.length, 7, 0].forEach(write)
    for (const length of lengths) {
      encoding.writeUint8(out, 0)
      write(length)
    }
  }
  write(deletions.length ? 1 : 0)
  if (deletions.length) {
    ;[deletions[0]![0], deletions.length].forEach(write)
    for (const [, clock, length] of deletions) [clock, length].forEach(write)
  }
  return encodeRow(encoding.toUint8Array(out))
}

describe('Incoming', () => {
  it('takes rows that fit, also from people who write at the same time', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello world'))
    const bob = device([first])
    const anns = [ann.edit((text) => text.delete(0, 5)), ann.edit((text) => text.insert(0, 'Bye'))]
    const bobs = [bob.edit((text) => text.insert(5, '!')), bob.edit((text) => text.delete(2, 6))]
    const incoming = new Incoming([])
    for (const row of [first, ...anns, ...bobs]) expect(incoming.take(row)).toBe('fits')
    // The same row again changes nothing.
    expect(new Incoming([first, ...anns]).take(anns[1]!)).toBe('fits')
  })

  it('takes a late row that builds on text the compacted row no longer has', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello world'))
    const late = device([first])
    const rows = [first, ann.edit((text) => text.delete(0, 11))]
    const compacted = deviceRow(rows)
    expect(new Incoming([compacted]).take(late.edit((text) => text.insert(5, '!')))).toBe('fits')
    expect(new Incoming([compacted]).take(late.edit((text) => text.delete(0, 3)))).toBe('fits')
  })

  it('sees that a row builds on one that is not there', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const refused = ann.edit((text) => text.insert(5, ' world'))
    const next = ann.edit((text) => text.insert(0, 'Oh. ')) // elsewhere in the text
    const deletes = ann.edit((text) => text.delete(9, 6)) // only what was refused
    const bob = device([first, refused])
    const behind = bob.edit((text) => text.insert(8, 'x')) // in what was refused
    for (const row of [next, deletes, behind]) expect(new Incoming([first]).take(row)).toBe('misses')
    const incoming = new Incoming([first, refused])
    for (const row of [next, deletes, behind]) expect(incoming.take(row)).toBe('fits')
  })

  it('does not blame a row for others that wait already', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const missing = ann.edit((text) => text.insert(5, ' world'))
    const waiting = [ann.edit((text) => text.insert(11, '!')), ann.edit((text) => text.delete(5, 6))]
    const bob = device([first])
    const next = bob.edit((text) => text.insert(0, 'Oh. '))
    expect(new Incoming([first, ...waiting]).take(next)).toBe('fits')
    expect(new Incoming([first, ...waiting, missing]).take(next)).toBe('fits')
  })

  it('refuses what is no update, or not written as base64', () => {
    const row = device().edit((text) => text.insert(0, 'Hello, everybody'))
    const bytes = Buffer.from(row, 'base64')
    const wrong = [
      ...['', 'hello', '????', `${row.slice(0, 8)} ${row.slice(8)}`, `${row.slice(0, 8)}\n${row.slice(8)}`],
      ...[bytes.subarray(0, 12).toString('base64'), Buffer.from('plain text').toString('base64')],
      bytes.toString('base64url') + '-',
    ]
    for (const one of wrong) expect(new Incoming([]).take(one), one).toBe('invalid')
  })

  it('refuses lengths nobody types, which would keep the server busy', () => {
    expect(new Incoming([]).take(crafted([1000]))).toBe('fits')
    expect(new Incoming([]).take(crafted([2 ** 40]))).toBe('invalid')
    expect(new Incoming([]).take(crafted([600_000, 600_000]))).toBe('invalid')
    const base = [crafted([900_000])]
    expect(new Incoming(base).take(crafted([], [[7, 0, 900_000]]))).toBe('fits')
    const repeated = Array.from({ length: 100 }, (): [number, number, number] => [7, 0, 900_000])
    expect(new Incoming(base).take(crafted([], repeated))).toBe('invalid')
  })

  it('goes on when a stored row cannot be read', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const next = ann.edit((text) => text.insert(5, '!'))
    expect(new Incoming(['BBB=', first]).take(next)).toBe('fits')
  })
})
