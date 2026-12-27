import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  agedRow,
  asSeen,
  compact,
  Copies,
  decodeRow,
  deviceRow,
  encodeRow,
  everTyped,
  historyRow,
  keepFormatting,
  kindsOf,
  lineAttributes,
  loadDescription,
  lostText,
  mentionsIn,
  mentionsOf,
  plainText,
  snapshotOf,
  textOf,
  type UndoStep,
} from '.'

// Without an editor. With one, and real people's edits: apps/client/src/editor.

/** A device that writes a row for every edit. */
class Device {
  rows: string[] = []
  doc = new Y.Doc()
  text = keepFormatting(textOf(this.doc))
  copies: Copies
  undoer: Y.UndoManager
  constructor(rows: string[] = []) {
    for (const row of rows) Y.applyUpdate(this.doc, decodeRow(row), 'row')
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'row') this.rows.push(encodeRow(update))
    })
    this.copies = new Copies(this.text)
    this.undoer = new Y.UndoManager(this.text, { trackedOrigins: new Set(['me']), captureTimeout: 0 })
  }
  edit(change: (text: Y.Text) => void) {
    this.doc.transact(() => change(this.text), 'me')
    return this
  }
  receive(...rows: string[]) {
    this.doc.transact(() => {
      for (const row of rows) Y.applyUpdate(this.doc, decodeRow(row), 'row')
      this.copies.settle('row')
    }, 'row')
  }
  undo() {
    const step = this.undoer.undoStack.at(-1) as unknown as UndoStep
    this.copies.prepare(step)
    this.doc.transact((tr) => {
      const since = Y.getState(this.doc.store, this.doc.clientID)
      this.undoer.undo()
      this.copies.record(tr, step, since)
    }, this.undoer)
  }
}
const written = (...lines: (string | object)[][]) =>
  new Device().edit((text) => {
    lines.forEach((line, n) => {
      for (const part of [...line, { l: `line${n}` }])
        if (typeof part === 'string') text.insert(text.length, part)
        else text.insertEmbed(text.length, part)
    })
  }).rows
const formats = (doc: Y.Doc) =>
  (textOf(doc).toDelta() as { insert: unknown; attributes?: object }[]).map((op) => [op.insert, op.attributes ?? null])

/** Two people delete the same word unseen, and both undo that unseen. */
function bothUndo() {
  const start = written(['alpha bravo charlie'])
  const [a, b] = [new Device(start), new Device(start)]
  for (const device of [a, b]) device.edit((text) => text.delete(6, 6))
  for (const device of [a, b]) device.undo()
  return { a, b, rows: [...start, ...a.rows, ...b.rows] }
}

describe('loadDescription', () => {
  it('gives an empty document for no rows', () => {
    expect(plainText(loadDescription([]))).toBe('')
  })
  it('gives the same in any order, also with a row before the ones it builds on', () => {
    const start = written(['alpha'], ['bravo'])
    const rows = [...start, ...new Device(start).edit((t) => t.insert(5, ' zulu')).edit((t) => t.insert(10, '!')).rows]
    expect(plainText(loadDescription(rows))).toBe('alpha zulu!\nbravo')
    expect(plainText(loadDescription([...rows].reverse()))).toBe('alpha zulu!\nbravo')
  })
  it('has text once that two people brought back unseen', () => {
    const { a, b, rows } = bothUndo()
    const alone = new Y.Doc()
    Y.applyUpdate(alone, Y.mergeUpdates(rows.map(decodeRow)))
    expect(textOf(alone).toString()).toContain('bravo bravo') // what the rule is for
    for (const order of [rows, [...rows].reverse()])
      expect(plainText(loadDescription(order))).toBe('alpha bravo charlie')
    a.receive(...b.rows)
    b.receive(...a.rows)
    expect([plainText(a.doc), plainText(b.doc)]).toEqual(['alpha bravo charlie', 'alpha bravo charlie'])
  })
  it('keeps the map of copies, also in a row for devices', () => {
    const { rows } = bothUndo()
    expect(loadDescription([deviceRow(rows)]).getMap('copies').size).toBe(2)
  })
  it('keeps deleted text only when asked', () => {
    const start = written(['alpha bravo'])
    const rows = [...start, ...new Device(start).edit((t) => t.delete(5, 6)).rows]
    const words = (row: string) => everTyped([row]).join()
    expect(words(historyRow(rows))).toContain('bravo')
    expect(words(deviceRow(rows))).not.toContain('bravo')
    expect(plainText(loadDescription([historyRow(rows)]))).toBe('alpha')
  })
  it('keeps bold where rows arrive one by one and formatting looks unneeded in between', () => {
    const start = written(['alpha bravo charlie'])
    const a = new Device(start).edit((t) => t.format(6, 5, { bold: true }))
    const b = new Device(start).edit((t) => t.delete(6, 5)).edit((t) => t.insert(6, 'zulu'))
    const rows = [...start, ...a.rows, ...b.rows]
    const want = formats(loadDescription(rows))
    for (const order of [rows, [...rows].reverse(), [...start, ...b.rows, ...a.rows]]) {
      const reader = new Device()
      for (const row of order) reader.receive(row)
      expect(formats(reader.doc)).toEqual(want)
      expect(formats(loadDescription(order))).toEqual(want)
    }
  })
})

describe('plainText', () => {
  it('has a line per line, mentions by name and a sign for what it does not know', () => {
    const rows = written(['hi ', { m: 'id-ann', n: 'Ann' }], [], [{ chart: 1 }, '!'])
    expect(plainText(loadDescription(rows))).toBe('hi @Ann\n\n[...]!')
  })
  it('has text behind the last line end', () => {
    const doc = loadDescription(written(['one']))
    textOf(doc).insert(textOf(doc).length, 'two')
    expect(plainText(doc)).toBe('one\ntwo')
  })
})

describe('lineAttributes', () => {
  it('gives defaults for what is missing or cannot be shown', () => {
    const doc = new Y.Doc()
    const kinds = kindsOf(doc)
    expect(lineAttributes(kinds, 'a')).toEqual({ kind: 'text', indent: 0, checked: false })
    for (const [key, value] of [
      ['a:kind', 'callout'],
      ['a:indent', 99],
      ['a:checked', 'yes'],
      ['b:kind', 'check'],
      ['b:indent', -2],
      ['b:checked', true],
    ] as const)
      kinds.set(key, value)
    expect(lineAttributes(kinds, 'a')).toEqual({ kind: 'text', indent: 8, checked: false })
    expect(lineAttributes(kinds, 'b')).toEqual({ kind: 'check', indent: 0, checked: true })
  })
})

describe('mentions', () => {
  const ann = { m: 'id-ann', n: 'Ann' }
  const bob = { m: 'id-bob', n: 'Bob' }
  it('names everybody in the text, once and in order', () => {
    const rows = written([bob, ' ', ann], [bob, { l: 'x', m: 'not one' }, { n: 'nor this' }])
    expect(mentionsOf(textOf(loadDescription(rows)))).toEqual(['id-bob', 'id-ann'])
  })
  it('names whom a row brings in, and nobody it takes out again or only deletes', () => {
    const start = written(['alpha'])
    const device = new Device(start)
    device
      .edit((t) => t.insertEmbed(0, ann))
      .edit((t) => t.delete(0, 1))
      .edit((t) => {
        t.insertEmbed(0, bob)
        t.delete(0, 1)
      })
    expect(device.rows.map(mentionsIn)).toEqual([['id-ann'], [], []])
    device.undoer.undoStack.pop()
    device.undo()
    expect(mentionsIn(device.rows.at(-1)!)).toEqual(['id-ann'])
  })
})

describe('history', () => {
  /** An app that keeps each line as a text of its own: one person replaces it by a copy, another types in it. */
  function replaced() {
    const doc = new Y.Doc()
    const lines = doc.getArray<Y.Text>('older')
    lines.insert(0, [new Y.Text('golf hotel')])
    const start = encodeRow(Y.encodeStateAsUpdate(doc))
    const edit = (change: (list: Y.Array<Y.Text>) => void) => {
      const own = new Y.Doc()
      Y.applyUpdate(own, decodeRow(start))
      const before = Y.encodeStateVector(own)
      own.transact(() => change(own.getArray('older')))
      return encodeRow(Y.encodeStateAsUpdate(own, before))
    }
    const copy = edit((list) => {
      list.delete(0, 1)
      list.insert(0, [new Y.Text('golf hotel')])
    })
    return { start, copy, typed: edit((list) => list.get(0).insert(10, ' zulu')) }
  }

  it('finds text that disappeared without being deleted, with its line', () => {
    const { start, copy, typed } = replaced()
    expect(lostText([start, copy, typed])).toMatchObject([{ text: ' zulu', line: 'golf hotel zulu' }])
    expect(lostText([historyRow([start, copy]), typed])).toMatchObject([{ text: ' zulu' }])
  })
  it('does not count what somebody deleted, or a copy that several undos left', () => {
    const { rows } = bothUndo()
    expect(lostText(rows)).toEqual([])
    expect(lostText([historyRow(rows)])).toEqual([])
    expect(lostText([...rows, ...new Device(rows).edit((t) => t.delete(0, 5)).rows])).toEqual([])
  })
  it('does not count text that waits for a missing row', () => {
    const start = written(['alpha'])
    const device = new Device(start).edit((t) => t.insert(5, ' one')).edit((t) => t.insert(9, ' two'))
    expect(lostText([...start, device.rows[1]!])).toEqual([])
    expect(everTyped([...start, device.rows[1]!]).join()).toContain(' two')
  })
  it('rebuilds what somebody saw from a snapshot', () => {
    const device = new Device(written(['alpha bravo']))
    const start = encodeRow(Y.encodeStateAsUpdate(device.doc))
    device.edit((t) => t.format(6, 5, { bold: true }))
    const snapshot = Y.encodeSnapshot(Y.snapshot(device.doc))
    const before = formats(device.doc)
    device.edit((t) => t.delete(0, 6)).edit((t) => t.insert(0, 'zulu '))
    const seen = asSeen(historyRow([start, ...device.rows]), snapshot)
    expect(plainText(seen)).toBe('alpha bravo')
    expect(formats(seen)).toEqual(before)
  })
})

/** What every character is, by its id: a letter, an object, formatting, or null where only its place is left. */
function contents(doc: Y.Doc): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const [client, structs] of doc.store.clients)
    for (const struct of structs)
      for (let i = 0; i < struct.length; i++) {
        const content = struct instanceof Y.Item ? struct.content : null
        const gone = !content || content instanceof Y.ContentDeleted
        const what = content instanceof Y.ContentString ? content.str[i] : JSON.stringify(content)
        out.set(`${client}.${struct.id.clock + i}`, gone ? null : what!)
      }
  return out
}
const whole = (row: string) => loadDescription([row], { keepDeleted: true })
const deletedIn = (snapshot: Uint8Array, id: string) => {
  const [client, clock] = id.split('.').map(Number)
  return Y.isDeleted(Y.decodeSnapshot(snapshot).ds, Y.createID(client!, clock!))
}

describe('removing text that was deleted before a version', () => {
  it('leaves what was deleted since, the later versions and the current text', () => {
    const device = new Device(written(['alpha bravo charlie delta']))
    const start = encodeRow(Y.encodeStateAsUpdate(device.doc))
    device.edit((t) => t.delete(6, 3)) // the first half of bravo
    const old = historyRow([start, ...device.rows])
    device.edit((t) => t.delete(6, 3)) // and the rest, which Yjs keeps together with it
    const next = historyRow([start, ...device.rows])
    device.edit((t) => t.delete(0, 6))
    const last = historyRow([start, ...device.rows])

    const aged = agedRow(last, snapshotOf(old))
    expect(everTyped([aged]).join('|')).not.toContain('bra')
    expect(everTyped([aged]).join('|')).toContain('vo')
    expect(everTyped([aged]).join('|')).toContain('alpha')
    expect(plainText(asSeen(aged, snapshotOf(old)))).toBe('alpha vo charlie delta')
    expect(plainText(asSeen(aged, snapshotOf(next)))).toBe('alpha charlie delta')
    expect(plainText(loadDescription([aged]))).toBe('charlie delta')
  })

  it('does no other harm, whatever people do, also offline', () => {
    const runs = Number(process.env.RUNS ?? 150)
    const first = Number(process.env.SEED ?? 1)
    const seen = { removed: 0, kept: 0, late: 0, copies: 0 }
    for (let seed = first; seed < first + runs; seed++) {
      let state = seed
      const roll = (n: number) => {
        state = (state + 0x6d2b79f5) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) % n
      }
      const start = written(['alpha bravo charlie'], ['delta echo'])
      const people = [0, 1, 2].map(() => new Device(start))
      const sent = [0, 0, 0] // of each person's rows, how many the server has
      const got = [0, 0, 0] // of the server's rows, how many each person has
      const server = [...start]
      let stored = 0 // of the server's rows, how many are in the history
      let aged: string | null = null
      let kept: string | null = null // the same, never aged
      let versions: { snapshot: Uint8Array; text: unknown }[] = []
      let limit: Uint8Array | null = null

      const send = (n: number) => {
        server.push(...people[n]!.rows.slice(sent[n]))
        sent[n] = people[n]!.rows.length
      }
      const compact = () => {
        const news = server.slice(stored)
        stored = server.length
        aged = historyRow([...(aged ? [aged] : []), ...news])
        kept = historyRow([...(kept ? [kept] : []), ...news])
        versions.push({ snapshot: snapshotOf(aged), text: formats(loadDescription(server)) })
        // Text of somebody who was offline can build on what is removed by now.
        if (limit) seen.late++
      }
      const check = () => {
        const now = formats(loadDescription(server.slice(0, stored)))
        expect(formats(loadDescription([aged!])), `seed ${seed}`).toEqual(now)
        expect(formats(loadDescription([deviceRow([aged!])])), `seed ${seed}`).toEqual(now)
        for (const { snapshot, text } of versions) expect(formats(asSeen(aged!, snapshot)), `seed ${seed}`).toEqual(text)
        const [have, all] = [contents(whole(aged!)), contents(whole(kept!))]
        expect([...have.keys()].sort()).toEqual([...all.keys()].sort())
        for (const [id, what] of all) {
          const old = limit !== null && deletedIn(limit, id)
          expect(have.get(id), `seed ${seed}, ${id}`).toBe(old ? null : what)
          if (old) seen.removed++
          else if (what !== null && deletedIn(versions.at(-1)!.snapshot, id)) seen.kept++
        }
      }
      for (let step = 0; step < 60; step++) {
        const n = roll(3)
        const one = people[n]!
        const { length } = one.text
        const at = roll(length + 1)
        const size = Math.min(length - at, 1 + roll(6))
        const what = roll(12)
        if (what < 4) one.edit((t) => t.insert(at, `w${step} `))
        else if (what < 7 && size) one.edit((t) => t.delete(at, size))
        else if (what === 7 && size) one.edit((t) => t.format(at, size, { bold: roll(2) ? true : null }))
        else if (what === 8) one.edit((t) => t.insertEmbed(at, roll(2) ? { l: `n${step}` } : { m: 'id-ann', n: 'Ann' }))
        else if (what > 8 && one.undoer.undoStack.length) one.undo()
        // The third is offline most of the time.
        if (roll(n === 2 ? 25 : 3) === 0) {
          one.receive(...server.slice(got[n]))
          send(n)
          got[n] = server.length
        }
        if (roll(6) === 0) compact()
        if (versions.length > 3 && roll(3) === 0) {
          const cut = 1 + roll(versions.length - 2)
          limit = versions[cut - 1]!.snapshot
          versions = versions.slice(cut)
          aged = agedRow(aged!, limit)
          check()
        }
      }
      for (const n of [0, 1, 2]) send(n)
      compact()
      check()
      seen.copies += loadDescription([aged!]).getMap('copies').size
    }
    if (process.env.RUNS) console.log(seen)
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(runs)
  }, 600_000)

  it('keeps rows that wait for a missing one', () => {
    const start = written(['alpha bravo'])
    const device = new Device(start).edit((t) => t.delete(0, 6))
    const old = historyRow([...start, ...device.rows])
    device.edit((t) => t.insert(5, ' one')).edit((t) => t.insert(9, ' two'))
    const [, missing, waiting] = device.rows
    const aged = agedRow(historyRow([old, waiting!]), snapshotOf(old))
    expect(plainText(loadDescription([aged]))).toBe('bravo')
    expect(plainText(loadDescription([aged, missing!]))).toBe('bravo one two')
    expect(plainText(loadDescription([deviceRow([aged]), missing!]))).toBe('bravo one two')
    expect(everTyped([aged]).join()).not.toContain('alpha')
  })
})

describe('compact', () => {
  const start = written(['alpha bravo'])
  const device = new Device(start).edit((t) => t.delete(0, 6)).edit((t) => t.insert(5, ' charlie'))
  it('gives what the server stores: all text, the text now, and a version of it', () => {
    const first = compact(null, start)
    const { history, device: row, snapshot, lost } = compact(first.history, device.rows)
    for (const word of ['alpha', 'charlie']) expect(everTyped([history]).join()).toContain(word)
    expect(everTyped([row]).join()).not.toContain('alpha')
    expect(plainText(loadDescription([row]))).toBe('bravo charlie')
    expect(plainText(asSeen(history, snapshot))).toBe('bravo charlie')
    expect(plainText(asSeen(history, first.snapshot))).toBe('alpha bravo')
    expect(lost).toEqual([])
  })
  it('leaves out a row that cannot be read, but fails for such a history, whose text would be lost', () => {
    expect(plainText(loadDescription([compact(null, [...start, 'BBB=']).device]))).toBe('alpha bravo')
    expect(() => compact('BBB=', start)).toThrow()
    expect(() => agedRow('BBB=', compact(null, start).snapshot)).toThrow()
  })
})
