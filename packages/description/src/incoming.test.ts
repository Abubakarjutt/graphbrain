import * as encoding from 'lib0/encoding'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  agedRow,
  asSeen,
  clientsIn,
  compact,
  decodeRow,
  deviceRow,
  encodeDoc,
  encodeRow,
  historyRow,
  type Fit,
  Incoming,
  keepFormatting,
  loadDescription,
  lostText,
  mentionsIn,
  MOST_COPIES,
  plainText,
  snapshotOf,
  textOf,
} from '.'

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

type Known = ConstructorParameters<typeof Incoming>[0]
/** The rows as Ann's, and what she sends next. */
const after = (...rows: string[]) => new Incoming(rows.map((data): Known[number] => ({ data, author: 'ann' })))

/** An update without text: pieces of nothing by one client, and what it deletes. */
function crafted(lengths: number[], deletions: [client: number, clock: number, length: number][] = [], client = 7) {
  const out = encoding.createEncoder()
  const write = (n: number) => encoding.writeVarUint(out, n)
  write(lengths.length ? 1 : 0)
  if (lengths.length) {
    ;[lengths.length, client, 0].forEach(write)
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

/** A few bytes that say: here `length` characters were, twice, and the second are copies of the first. */
function hollow(client: number, length: number, marked: number, text = '') {
  const out = encoding.createEncoder()
  const write = (n: number) => encoding.writeVarUint(out, n)
  ;[1, 2, client, 0].forEach(write)
  encoding.writeUint8(out, text ? 4 : 1) // letters, or deleted ones
  write(1)
  encoding.writeVarString(out, 'lines')
  if (text) encoding.writeVarString(out, text)
  else write(2 * length)
  encoding.writeUint8(out, 8 | 32) // a value in a map
  write(1)
  encoding.writeVarString(out, 'copies')
  encoding.writeVarString(out, `${client.toString(36)}.${length.toString(36)}`)
  write(1)
  encoding.writeAny(out, [marked, client, 0])
  write(0)
  return encodeRow(encoding.toUint8Array(out))
}

/** A letter with invented neighbours: behind `left` and before `right`, wherever those are. */
function between(id: [client: number, clock: number], left: [number, number], right: [number, number]) {
  const out = encoding.createEncoder()
  const write = (n: number) => encoding.writeVarUint(out, n)
  ;[1, 1, ...id].forEach(write)
  encoding.writeUint8(out, 4 | 0x80 | 0x40) // letters, with both neighbours
  ;[...left, ...right].forEach(write)
  encoding.writeVarString(out, '!')
  write(0)
  return encodeRow(encoding.toUint8Array(out))
}
/** Rows that Yjs reads as one text together, and as less of it once it has tidied up what was deleted. */
function hanging() {
  const ann = device()
  const start = ann.edit((text) => text.insert(0, 'Start. '))
  const bob = device([start])
  const nested = bob.edit((text) => {
    const inner = new Y.Text()
    text.doc!.getMap('kinds').set('a', inner)
    inner.insert(0, 'c')
  })
  const me = bob.doc.clientID
  const forged = between([me, 2], [ann.doc.clientID, 6], [me, 1])
  ann.receive(nested)
  ann.receive(forged)
  const words = ann.edit((text) => text.insert(text.length, 'Important.'))
  bob.receive(forged)
  const gone = bob.edit((text) => text.doc!.getMap('kinds').delete('a'))
  return { start, nested, all: [start, nested, forged, words, gone] }
}

describe('Incoming', () => {
  it('takes rows that fit, also from people who write at the same time', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello world'))
    const bob = device([first])
    const anns = [ann.edit((text) => text.delete(0, 5)), ann.edit((text) => text.insert(0, 'Bye'))]
    const bobs = [bob.edit((text) => text.insert(5, '!')), bob.edit((text) => text.delete(2, 6))]
    const incoming = after()
    for (const row of [first, ...anns]) expect(incoming.take(row, 'ann')).toBe('fits')
    for (const row of bobs) expect(incoming.take(row, 'bob')).toBe('fits')
    // The same rows again bring nothing.
    for (const row of [first, ...anns]) expect(incoming.take(row, 'ann')).toBe('known')
    expect(after(first, ...anns).take(anns[1]!, 'ann')).toBe('known')
  })

  it('takes a late row that builds on text the compacted row no longer has', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello world'))
    const late = device([first])
    const rows = [first, ann.edit((text) => text.delete(0, 11))]
    const compacted = deviceRow(rows)
    expect(after(compacted).take(late.edit((text) => text.insert(5, '!')), 'ann')).toBe('fits')
    expect(after(compacted).take(late.edit((text) => text.delete(0, 3)), 'ann')).toBe('fits')
  })

  it('sees that a row builds on one that is not there', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const refused = ann.edit((text) => text.insert(5, ' world'))
    const next = ann.edit((text) => text.insert(0, 'Oh. ')) // elsewhere in the text
    const deletes = ann.edit((text) => text.delete(9, 6)) // only what was refused
    const bob = device([first, refused])
    const behind = bob.edit((text) => text.insert(8, 'x')) // in what was refused
    for (const row of [next, deletes, behind]) expect(after(first).take(row, 'ann')).toBe('misses')
    const incoming = after(first, refused)
    for (const row of [next, deletes, behind]) expect(incoming.take(row, 'ann')).toBe('fits')
  })

  it('does not blame a row for others that wait already', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const missing = ann.edit((text) => text.insert(5, ' world'))
    const waiting = [ann.edit((text) => text.insert(11, '!')), ann.edit((text) => text.delete(5, 6))]
    const bob = device([first])
    const next = bob.edit((text) => text.insert(0, 'Oh. '))
    expect(after(first, ...waiting).take(next, 'ann')).toBe('fits')
    expect(after(first, ...waiting, missing).take(next, 'ann')).toBe('fits')
  })

  it('refuses what is no update, or not written as base64', () => {
    const row = device().edit((text) => text.insert(0, 'Hello, everybody'))
    const bytes = Buffer.from(row, 'base64')
    const wrong = [
      ...['', 'hello', '????', `${row.slice(0, 8)} ${row.slice(8)}`, `${row.slice(0, 8)}\n${row.slice(8)}`],
      ...[bytes.subarray(0, 12).toString('base64'), Buffer.from('plain text').toString('base64')],
      bytes.toString('base64url') + '-',
    ]
    for (const one of wrong) expect(after().take(one, 'ann'), one).toBe('invalid')
  })

  it('refuses lengths nobody types, which would keep the server busy', () => {
    expect(after().take(crafted([1000]), 'ann')).toBe('fits')
    expect(after().take(crafted([2 ** 40]), 'ann')).toBe('invalid')
    expect(after().take(crafted([600_000, 600_000]), 'ann')).toBe('invalid')
    const base = [crafted([900_000])]
    expect(after(...base).take(crafted([], [[7, 0, 900_000]]), 'ann')).toBe('fits')
    const repeated = Array.from({ length: 100 }, (): [number, number, number] => [7, 0, 900_000])
    expect(after(...base).take(crafted([], repeated), 'ann')).toBe('invalid')
  })

  it('refuses copies of text the row does not send', () => {
    expect(hollow(1000, 499_990, 499_990).length).toBeLessThan(70)
    expect(after().take(hollow(1000, 499_990, 499_990), 'ann')).toBe('invalid')
    expect(after().take(hollow(1000, 1, 1), 'ann')).toBe('invalid')
    expect(after().take(hollow(1000, 5, 5, 'hellohello'), 'ann')).toBe('fits')
  })

  it('refuses more copies than a description can be opened with, and only those', () => {
    const half = 100_000
    const row = (n: number) => hollow(1000 + n, half, half, 'x'.repeat(2 * half))
    const rows = Array.from({ length: MOST_COPIES / half }, (_, n) => row(n))
    const incoming = after()
    for (const one of rows) expect(incoming.take(one, 'ann')).toBe('fits')
    // Counted over all rows, also those that were stored before, and after they were compacted.
    for (const stored of [rows, [deviceRow(rows)]]) {
      expect(after(...stored).take(device().edit((text) => text.insert(0, 'Hello')), 'bob')).toBe('fits')
      expect(after(...stored).take(hollow(5, 1, 1, 'xx'), 'bob')).toBe('invalid')
    }
    expect(plainText(loadDescription(rows))).toHaveLength(MOST_COPIES)
  })

  /** Values under one key of the map of copies, each with the neighbours it claims to have. */
  type Entry = { client: number; left?: number; right?: number; length: number }
  function entries(source: number, claimed: number, all: Entry[]) {
    const key = `${source.toString(36)}.${claimed.toString(36)}`
    return all.map(({ client, left, right, length }) => {
      const out = encoding.createEncoder()
      const write = (n: number) => encoding.writeVarUint(out, n)
      ;[1, 2, client, 0].forEach(write)
      encoding.writeUint8(out, 8 | (left ? 128 : 0) | (right ? 64 : 0) | 32)
      for (const id of [left, right]) if (id) [id, 0].forEach(write)
      if (!left && !right) {
        write(1)
        for (const name of ['copies', key]) encoding.writeVarString(out, name)
      }
      write(1)
      encoding.writeAny(out, [length, source, 0])
      encoding.writeUint8(out, 4) // and a letter
      write(1)
      for (const words of ['lines', 'x']) encoding.writeVarString(out, words)
      write(0)
      return encodeRow(encoding.toUint8Array(out))
    })
  }

  it('refuses a second value for the same copy, which it could hide and another device show', () => {
    const [source, claimed] = [1000, 1000]
    const start = after()
    expect(start.take(crafted([claimed, claimed], [], source), 'ann')).toBe('fits')
    const [high, middle, low, top] = [source + 3, source + 2, source + 1, source + 4]
    const [first, ...others] = entries(source, claimed, [
      { client: high, length: 1 },
      { client: middle, left: high, right: high, length: 1 },
      { client: low, left: high, length: claimed },
      { client: top, right: high, length: claimed },
      { client: low, length: 1 },
    ])
    for (const other of others) {
      const incoming = after(crafted([claimed, claimed], [], source))
      expect(incoming.take(first!, 'ann')).toBe('fits')
      expect(incoming.take(other, 'ann')).toBe('invalid')
      expect(after(crafted([claimed, claimed], [], source), first!).take(other, 'ann')).toBe('invalid')
    }
    // Two in one row.
    const ann = device()
    const twice = ann.edit((text) => {
      text.insert(0, 'xx')
      const own = ann.doc.clientID.toString(36)
      for (let i = 0; i < 2; i++) text.doc!.getMap('copies').set(`${own}.1`, [1, ann.doc.clientID, 0])
    })
    expect(after().take(twice, 'ann')).toBe('invalid')
  })

  it('opens with no more copies than allowed, whatever was stored', () => {
    const rows = Array.from({ length: 6 }, (_, n) => hollow(1000 + n, 499_990, 499_990))
    const doc = loadDescription([...rows, device().edit((text) => text.insert(0, 'Hello'))])
    expect(plainText(doc)).toBe('Hello')
    const text = 'x'.repeat(400_000)
    // The sixth is past the limit, so both of its halves stay.
    const full = Array.from({ length: 6 }, (_, n) => hollow(1000 + n, 200_000, 200_000, text))
    expect(plainText(loadDescription(full))).toHaveLength(5 * 200_000 + 400_000)
    // One entry that claims more than there can be does not use up the room of the others.
    const huge = hollow(900, 5, 2 ** 40, 'x'.repeat(10))
    expect(plainText(loadDescription([huge, hollow(1000, 5, 5, 'hellohello')]))).toHaveLength(15)
  })

  it('leaves a description that opens after many small rows that claim a lot', () => {
    const rows: string[] = []
    const incoming = after()
    const claim = (client: number) => {
      const one = device()
      one.doc.clientID = client
      // Typed and deleted at once: only the number is sent.
      return one.edit((text) => {
        text.insert(0, 'x'.repeat(900_000))
        text.delete(0, 900_000)
      })
    }
    const deletes = (client: number) => crafted([], [[client, 0, 900_000]])
    for (let client = 1; client <= 40; client++) {
      for (const row of [claim(client), deletes(client)]) {
        expect(row.length).toBeLessThan(100)
        expect(incoming.take(row, 'ann')).toBe('fits')
        rows.push(row)
      }
    }
    expect(plainText(loadDescription(rows))).toBe('')
    expect(lostText(rows)).toEqual([])
    expect(lostText([historyRow(rows)])).toEqual([])
  })

  it('refuses what Yjs counts in a text but does not show', () => {
    const contents = [
      () => new Y.ContentAny([1, 2, 3]),
      () => new Y.ContentBinary(new Uint8Array(3)),
      () => new Y.ContentDoc(new Y.Doc()),
      () => new Y.ContentType(new Y.Map()),
      () => new Y.ContentJSON([1]),
    ]
    for (const content of contents) {
      const ann = device()
      const first = ann.edit((text) => text.insert(0, 'ab'))
      const row = ann.edit((text) =>
        text.doc!.transact((tr) => {
          const { doc, _start: right } = text as unknown as { doc: Y.Doc; _start: Y.Item }
          const id = Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID))
          new Y.Item(id, null, null, right, right.id, text, null, content()).integrate(tr, 0)
        }),
      )
      expect(after(first).take(row, 'ann'), content.toString()).toBe('invalid')
    }
    // The same kind of value is fine beside the text, and a mention or a line's end in it.
    const ann = device()
    const incoming = after()
    expect(incoming.take(ann.edit(({ doc }) => doc!.getMap('kinds').set('a:indent', 2)), 'ann')).toBe('fits')
    expect(incoming.take(ann.edit((text) => text.insertEmbed(0, { l: 'a' })), 'ann')).toBe('fits')
  })

  it('goes on when a stored row cannot be read', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const next = ann.edit((text) => text.insert(5, '!'))
    expect(after('BBB=', first).take(next, 'ann')).toBe('fits')
  })

  it('refuses a row that says something else where the server has text already', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    // The same device number, starting again: what a copied or changed app could send.
    const again = device()
    again.doc.clientID = ann.doc.clientID
    const other = again.edit((text) => text.insert(0, 'Something longer'))
    const within = again.edit((text) => text.insert(3, '???'))
    for (const row of [other, within]) expect(after(first).take(row, 'ann')).not.toBe('fits')
    expect(after(first).take(other, 'ann')).toBe('invalid')
    // Had one been stored all the same, others could still load the text and write.
    const bob = device([first])
    const incoming = after(first, other)
    expect(incoming.take(bob.edit((text) => text.insert(0, 'Oh. ')), 'bob')).toBe('fits')
    expect(plainText(loadDescription([first, other]))).toMatch(/^Hello/)
  })

  it('refuses types and documents inside the description, wherever they are', () => {
    const { start, nested } = hanging()
    expect(after(start).take(nested, 'bob')).toBe('invalid')
    const inside = [() => new Y.Text(), () => new Y.Map(), () => new Y.Array(), () => new Y.XmlElement()]
    for (const make of inside) {
      const places = [
        device().edit(({ doc }) => doc!.getMap('kinds').set('a:kind', make())),
        device().edit(({ doc }) => doc!.getMap('other').set('a', make())),
        device().edit(({ doc }) => doc!.getArray('other').insert(0, [make()])),
        device().edit((text) => text.insertEmbed(0, make())),
      ]
      for (const row of places) expect(after().take(row, 'ann')).toBe('invalid')
    }
    const other = device().edit(({ doc }) => doc!.getMap('kinds').set('a:kind', new Y.Doc()))
    expect(after().take(other, 'ann')).toBe('invalid')
  })

  it('refuses text under the device number of somebody else', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const forged = ann.edit((text) => text.insert(5, ' from Ann'))
    expect(after(first).take(forged, 'bob')).toBe('invalid')
    expect(after(first).take(forged, 'ann')).toBe('fits')
    const incoming = after()
    expect(incoming.take(first, 'ann')).toBe('fits')
    expect(incoming.take(forged, 'bob')).toBe('invalid')
    // The row that replaces many has no author, so it says nothing about whose number it is.
    expect(new Incoming([{ data: first, author: null }]).take(forged, 'ann')).toBe('fits')
  })

  it('refuses copies that make no sense, and loading skips them', () => {
    const values = [null, 5, 'x', {}, [], [1], ['1', 1, 0], [0, 1, 0], [-1, 1, 0], [1.5, 1, 0], [1, null, 0], [1, 1, 0, 0]]
    const entries: [string, unknown][] = [
      ...values.map((value): [string, unknown] => ['1.0', value]),
      ...['', '1', '1.', '.1', '1.1.1', '-1.0', 'a b.0', '__proto__'].map((key): [string, unknown] => [key, [1, 1, 0]]),
    ]
    for (const [key, value] of entries) {
      const ann = device()
      const first = ann.edit((text) => text.insert(0, 'Hello'))
      const row = ann.edit(() => ann.doc.getMap('copies').set(key, value))
      const label = JSON.stringify([key, value])
      expect(after(first).take(row, 'ann'), label).toBe('invalid')
      expect(plainText(loadDescription([first, row])), label).toBe('Hello')
    }
    // One that was stored all the same is not held against the next row.
    const ann = device()
    const first = ann.edit(() => ann.doc.getMap('copies').set('1.0', null))
    expect(after(first).take(ann.edit((text) => text.insert(0, 'Hello')), 'ann')).toBe('fits')
    expect(after().take(device().edit((text) => text.doc!.getMap('copies').set('1.0', [1, 1, 0])), 'ann')).toBe('misses')
  })
})

describe('changed bytes', () => {
  /** Numbers that look random, the same ones every time. */
  function dice(seed: number) {
    return (below: number) => {
      seed = (seed + 0x6d2b79f5) | 0
      let n = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n
      return ((n ^ (n >>> 14)) >>> 0) % below
    }
  }
  /** Two people who write, format, mention, undo and delete, with their rows in the order they were sent. */
  function conversation(roll: (below: number) => number) {
    const rows: { data: string; author: string }[] = []
    const two = ['ann', 'bob'].map((author, n) => {
      const one = device()
      one.doc.clientID = 1000 + roll(1_000_000) * 2 + n
      return { ...one, author }
    })
    for (let i = 0; i < 8; i++) {
      const { edit, author } = two[roll(2)]!
      const data = edit((text) => {
        const at = roll(text.length + 1)
        const left = text.length - at
        const kind = roll(6)
        if (kind === 0 && left) text.delete(at, 1 + roll(left))
        else if (kind === 1 && left) text.format(at, 1 + roll(left), { size: roll(1e9) }) // always a change
        else if (kind === 2) text.insertEmbed(at, { m: `person-${i}`, n: 'Ann' })
        else if (kind === 3) {
          text.insertEmbed(at, { l: `line${i}` })
          text.doc!.getMap('kinds').set(`line${roll(3)}:kind`, 'bullet')
        } else if (kind === 4 && text.length) {
          const { clientID } = text.doc!
          const clock = Y.getState(text.doc!.store, clientID)
          text.insert(at, 'z')
          text.doc!.getMap('copies').set(`${clientID.toString(36)}.${clock.toString(36)}`, [1, clientID, clock])
        } else text.insert(at, 'some words '.slice(roll(9)))
      })
      rows.push({ data, author })
      two.forEach((one) => one.author === author || one.receive(data))
    }
    return rows
  }
  function damage(row: string, roll: (below: number) => number) {
    const bytes = [...Buffer.from(row, 'base64')]
    for (let i = 0; i <= roll(3); i++) {
      const at = roll(bytes.length)
      const kind = roll(8)
      if (kind === 0) bytes.splice(at, 1)
      else if (kind === 1) bytes.splice(at, 0, roll(256))
      else if (kind < 5) bytes[at] = Math.max(0, Math.min(255, bytes[at]! + roll(5) - 2))
      else bytes[at] = roll(256)
    }
    return encodeRow(Uint8Array.from(bytes))
  }

  it('are refused, or do no harm', () => {
    const count: Record<Fit, number> = { fits: 0, misses: 0, invalid: 0, known: 0 }
    const runs = Number(process.env.ROWS ?? 3000)
    const first = Number(process.env.SEED ?? 1)
    for (let seed = first; seed < first + runs; seed++) {
      const roll = dice(seed)
      const rows = conversation(roll)
      const at = roll(rows.length)
      const before = rows.slice(0, at)
      const { author, data } = rows[at]!
      // Known: two people deleted the same.
      expect(new Incoming(before).take(data, author), `seed ${seed}`).toMatch(/^(fits|known)$/)
      const changed = damage(data, roll)
      const fit = new Incoming(before).take(changed, author)
      count[fit]++
      if (fit !== 'fits') continue

      const all = [...before.map((row) => row.data), changed]
      const loaded = new Y.Doc()
      const step = new Y.Doc()
      for (const doc of [loaded, step]) keepFormatting(textOf(doc))
      const check = () => {
        // Without the safety net of loadDescription, and as a device that gets rows one by one.
        Y.applyUpdate(loaded, Y.mergeUpdates(all.map(decodeRow)))
        for (const row of all) Y.applyUpdate(step, decodeRow(row))
        for (const doc of [loaded, step]) {
          expect(doc.store.pendingStructs).toBeNull()
          expect(doc.store.pendingDs).toBeNull()
        }
        // A changed neighbour can still put letters in another order from one device to the next.
        const letters = (doc: Y.Doc) => [...plainText(doc).replaceAll('\n', '')].sort().join('')
        expect(letters(step)).toBe(letters(loaded))
        plainText(loadDescription(all))
        plainText(loadDescription([historyRow(all)]))
        plainText(loadDescription([deviceRow(all)]))
        lostText(all)
        mentionsIn(changed)
        const reader = device(all)
        const next = reader.edit((text) => text.insert(0, 'Next'))
        expect(new Incoming([...before, { data: changed, author }]).take(next, 'carl')).toBe('fits')
      }
      expect(check, `seed ${seed}`).not.toThrow()
    }
    if (process.env.ROWS) console.log(count)
    for (const kind of ['fits', 'misses', 'invalid'] as const) expect(count[kind]).toBeGreaterThan(runs / 50)
  }, 600_000)
})

describe('Incoming, once the server compacted the rows', () => {
  /** As the server stores it: one row by nobody, and who had which client id. */
  const compacted = (rows: string[], owners: [number, string][]) =>
    new Incoming([{ data: deviceRow(rows), author: null }], owners)

  it('still knows whose client id it is, and lets nobody use one without an owner', () => {
    const ann = device()
    const first = ann.edit((text) => text.insert(0, 'Hello'))
    const next = ann.edit((text) => text.insert(5, ' world'))
    const { clientID } = ann.doc
    expect(clientsIn(first)).toEqual([clientID])
    expect(clientsIn(ann.edit((text) => text.delete(0, 1)))).toEqual([]) // only deletes
    const owners: [number, string][] = [[clientID, 'ann']]
    expect(compacted([first], owners).take(next, 'bob')).toBe('invalid')
    expect(compacted([first], owners).take(next, 'ann')).toBe('fits')
    expect(compacted([first], []).take(next, 'bob')).toBe('invalid')
    expect(compacted([first], owners).take(device().edit((text) => text.insert(0, 'Hi')), 'bob')).toBe('fits')
  })

  it('counts copies as before, also with deleted text removed, and after more rounds', () => {
    const part = MOST_COPIES / 5
    const row = (n: number, size: number) => hollow(1000 + n, size, size, 'x'.repeat(2 * size))
    const rows = [0, 1, 2, 3].map((n) => row(n, part))
    const owners = rows.flatMap((one) => clientsIn(one).map((client): [number, string] => [client, 'ann']))
    const history = historyRow(rows)
    const again = historyRow([history])
    const aged = agedRow(again, snapshotOf(again))
    for (const stored of [rows, [again], [aged]]) {
      // Exactly what is left fits, and not one more.
      const incoming = compacted(stored, owners)
      expect(incoming.take(row(8, part), 'ann')).toBe('fits')
      expect(incoming.take(hollow(5, 1, 1, 'xx'), 'ann')).toBe('invalid')
      expect(compacted(stored, owners).take(row(8, part + 1), 'ann')).toBe('invalid')
    }
  }, 60_000)

  it('goes on although the compacted row has more than one row from people may have', () => {
    const people = [1, 2, 3].map((client) => {
      const one = device()
      one.doc.clientID = client
      return one
    })
    const rows = people.flatMap((one) => [
      one.edit((text) => text.insert(0, 'x'.repeat(900_000))),
      one.edit((text) => text.delete(0, 900_000)),
    ])
    const incoming = compacted(rows, [1, 2, 3].map((client) => [client, 'ann']))
    expect(incoming.take(people[0]!.edit((text) => text.insert(0, 'Hello')), 'ann')).toBe('fits')
  })
})

describe('lostText', () => {
  it('goes on when a row cannot be read', () => {
    const first = device().edit((text) => text.insert(0, 'Hello'))
    expect(lostText(['BBB=', first, 'no update'])).toEqual([])
    expect(clientsIn('BBB=')).toEqual([])
  })
})

describe('rows that lose text when they become one', () => {
  it('are not replaced, and neither is the history they are in', () => {
    const { all } = hanging()
    expect(plainText(loadDescription(all))).toBe('Start. !Important.')
    expect(() => deviceRow(all)).toThrow('loses text')
    expect(() => compact(null, all)).toThrow('loses text')
    // The history itself still has everything, until what was deleted is taken out.
    const history = historyRow(all)
    expect(plainText(loadDescription([history]))).toBe('Start. !Important.')
    expect(() => compact(history, [])).toThrow('loses text')
    expect(() => agedRow(history, snapshotOf(history))).toThrow('loses text')
    expect(() => encodeDoc(asSeen(history, snapshotOf(history)))).toThrow('loses text')
  })
  it('are noticed too when the text that hangs there was deleted since, but a version shows it', () => {
    const { all } = hanging()
    const before = historyRow(all)
    const history = historyRow([before, device(all).edit((text) => text.delete(0, text.length))])
    expect(plainText(asSeen(history, snapshotOf(before)))).toBe('Start. !Important.')
    expect(() => agedRow(history, snapshotOf(before))).toThrow('loses text')
  })
})
