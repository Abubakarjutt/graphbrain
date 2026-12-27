import * as encoding from 'lib0/encoding'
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
  it('finds the same as looking at every character by itself', () => {
    /** The plain way: too slow for the server, but easy to check. */
    const slowly = (rows: string[]) => {
      const doc = new Y.Doc({ gc: false })
      Y.applyUpdate(doc, Y.mergeUpdates(rows.map(decodeRow)))
      const updates = rows.map((row) => Y.decodeUpdate(decodeRow(row)))
      const deleted = new Set<string>()
      for (const { ds } of updates)
        for (const [client, ranges] of ds.clients)
          for (const { clock, len } of ranges) for (let i = 0; i < len; i++) deleted.add(`${client}:${clock + i}`)
      const lost = new Map<string, string>()
      for (const { id, ...struct } of updates.flatMap(({ structs }) => structs)) {
        if (!('content' in struct) || !(struct.content instanceof Y.ContentString)) continue
        for (let i = 0; i < struct.length; i++) {
          const clock = id.clock + i
          if (deleted.has(`${id.client}:${clock}`) || clock >= Y.getState(doc.store, id.client)) continue
          const structs = doc.store.clients.get(id.client)!
          if (structs[Y.findIndexSS(structs, clock)]!.deleted) lost.set(`${id.client}:${clock}`, struct.content.str[i]!)
        }
      }
      return [...lost.values()].sort().join('')
    }
    /** What each text of its own ever said, none of them long enough to be cut. */
    const linesIn = (rows: string[]) => {
      const doc = new Y.Doc({ gc: false })
      Y.applyUpdate(doc, Y.mergeUpdates(rows.map(decodeRow)))
      const items = [...doc.store.clients.values()].flat().filter((item) => item instanceof Y.Item)
      return items
        .filter(({ left, content }) => !left && content instanceof Y.ContentString)
        .map((first) => {
          let line = ''
          for (let i: Y.Item | null = first; i; i = i.right) line += i.content instanceof Y.ContentString ? i.content.str : ''
          return line
        })
    }
    let found = 0
    for (let seed = 1; seed <= 400; seed++) {
      let n = seed * 7919
      const roll = (below: number) => ((n = (n * 1103515245 + 12345) & 0x7fffffff) >> 8) % below
      const rows: string[] = []
      // Lines as texts of their own, replaced by a copy when somebody changes their kind.
      const three = [1, 2, 3].map((clientID) => {
        const doc = new Y.Doc()
        doc.clientID = clientID
        doc.on('update', (update: Uint8Array, origin: unknown) => {
          if (origin !== 'row') rows.push(encodeRow(update))
        })
        return doc
      })
      three[0]!.getArray('older').insert(0, [new Y.Text('golf'), new Y.Text('hotel')])
      for (let step = 0; step < 24; step++) {
        const doc = three[roll(3)]!
        const lines = doc.getArray<Y.Text>('older')
        const kind = roll(5)
        if (kind === 0 || !lines.length) for (const row of [...rows]) Y.applyUpdate(doc, decodeRow(row), 'row')
        else {
          const at = roll(lines.length)
          const line = lines.get(at)
          const text = line.toString()
          if (kind === 1)
            doc.transact(() => {
              lines.delete(at, 1)
              lines.insert(at, [new Y.Text(text)])
            })
          else if (kind === 2 && text) line.delete(roll(text.length), 1 + roll(2))
          else line.insert(roll(text.length + 1), 'uvwxyz'.slice(roll(5)))
        }
      }
      if (seed % 3 === 0) rows.splice(1 + roll(rows.length - 1), 1)
      const lost = lostText(rows)
      const letters = lost.flatMap(({ text }) => [...text])
      expect(letters.sort().join(''), `seed ${seed}`).toBe(slowly(rows))
      const lines = linesIn(rows)
      for (const { text, line } of lost) {
        expect(line, `seed ${seed}`).toContain(text[0])
        expect(lines, `seed ${seed}`).toContain(line)
      }
      if (lost.length) found++
    }
    expect(found).toBeGreaterThan(200)
  })
  it('gives only the surroundings of lost text in a long line', () => {
    const { copy, start } = replaced()
    const own = new Y.Doc()
    Y.applyUpdate(own, decodeRow(start))
    const before = Y.encodeStateVector(own)
    own.getArray<Y.Text>('older').get(0).insert(10, `${'a'.repeat(5000)} zulu ${'b'.repeat(5000)}`)
    const [lost] = lostText([start, copy, encodeRow(Y.encodeStateAsUpdate(own, before))])
    expect(lost!.text).toHaveLength(10_006)
    expect(lost!.line!.length).toBeLessThan(2100)
    expect(lost!.line).toMatch(/^golf hotela+…$/)
  })
  it('does not look through a whole line of things that say nothing', () => {
    const { copy, start } = replaced()
    const own = new Y.Doc()
    Y.applyUpdate(own, decodeRow(start))
    const before = Y.encodeStateVector(own)
    const line = own.getArray<Y.Text>('older').get(0)
    own.transact(() => {
      line.insert(10, ' zulu')
      for (let i = 0; i < 1500; i++) line.insertEmbed(15, { odd: i })
      line.insert(line.length, 'far')
    })
    const lost = lostText([start, copy, encodeRow(Y.encodeStateAsUpdate(own, before))])
    expect(lost.map((one) => one.line)).toEqual(['golf hotel zulu…', '…far'])
  })
  it('stays small when somebody makes many pieces of lost text in one line', () => {
    // Letters that overwrite each other as the value of one key, which no honest app writes.
    const doc = new Y.Doc()
    const out: string[] = []
    const letters = (count: number) => {
      const encoder = encoding.createEncoder()
      const write = (value: number) => encoding.writeVarUint(encoder, value)
      ;[1, 2 * count, 9, 0].forEach(write)
      for (let i = 0; i < count; i++) {
        encoding.writeUint8(encoder, 4 | 32)
        write(1)
        for (const name of ['odd', 'key', 'lost words']) encoding.writeVarString(encoder, name)
        encoding.writeUint8(encoder, 0)
        write(1)
      }
      write(0)
      return encodeRow(encoding.toUint8Array(encoder))
    }
    out.push(letters(8000))
    Y.applyUpdate(doc, decodeRow(out[0]!))
    const lost = lostText(out)
    expect(lost.length).toBeGreaterThan(7000)
    expect(lost.every(({ line }) => line === null)).toBe(true)

    // The same in a line: one person replaced it, another had typed all over it.
    const { start, copy } = replaced()
    const own = new Y.Doc()
    Y.applyUpdate(own, decodeRow(start))
    const before = Y.encodeStateVector(own)
    const line = own.getArray<Y.Text>('older').get(0)
    own.transact(() => {
      for (let i = 0; i < 8000; i++) {
        line.insert(1, 'uv')
        own.getArray('odd').push([i]) // so that the next is not typed right after it
      }
    })
    const many = lostText([start, copy, encodeRow(Y.encodeStateAsUpdate(own, before))])
    expect(many).toHaveLength(8000)
    expect(many.reduce((sum, { line }) => sum + (line?.length ?? 0), 0)).toBeLessThan(1_010_000)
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
  it('gives the line of lost text without what had been deleted from it before', () => {
    const doc = new Y.Doc()
    doc.getArray('older').insert(0, [new Y.Text('golf secret hotel')])
    const first = encodeRow(Y.encodeStateAsUpdate(doc))
    const edit = (rows: string[], change: (list: Y.Array<Y.Text>) => void) => {
      const own = new Y.Doc()
      for (const row of rows) Y.applyUpdate(own, decodeRow(row))
      let row = ''
      own.on('update', (update: Uint8Array) => (row = encodeRow(update)))
      own.transact(() => change(own.getArray('older')))
      return row
    }
    const cut = edit([first], (list) => list.get(0).delete(5, 7))
    const { history } = compact(null, [first, cut])
    const typed = edit([first, cut], (list) => list.get(0).insert(10, ' zulu'))
    const replaced = edit([first, cut], (list) => {
      list.get(0).delete(0, 1) // just now, so it can still be shown
      list.delete(0, 1)
    })
    expect(compact(history, [replaced, typed]).lost).toMatchObject([{ text: ' zulu', line: 'golf hotel zulu' }])
  })
  it('leaves out a row that cannot be read, but fails for such a history, whose text would be lost', () => {
    expect(plainText(loadDescription([compact(null, [...start, 'BBB=']).device]))).toBe('alpha bravo')
    expect(() => compact('BBB=', start)).toThrow()
    expect(() => agedRow('BBB=', compact(null, start).snapshot)).toThrow()
  })
})
