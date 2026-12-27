import { randomInt, randomUUID } from 'node:crypto'
import {
  asSeen,
  encodeDoc,
  encodeRow,
  everTyped,
  loadDescription,
  MOST_COPIES,
  plainText,
  snapshotOf,
  textOf,
} from '@graphbrain/description'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { ageHistory } from '../src/jobs/ageHistory'
import { compactUpdates } from '../src/jobs/compactUpdates'
import { startEvery } from '../src/jobs/daily'
import { addMember, overlap, testApp, type Person } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { hangingRows, openWith, rowsOf, store, type Place } from './helpers/descriptions'
import { addProject } from './helpers/projects'

/*
 * Compacting descriptions and removing old deleted text: sections 7 and 10 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md. Who sees the history is
 * in history.test.ts.
 */

afterAll(() => sql.end())

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// The jobs read every company, and other test files have rows of today. A time long ago keeps
// each test to the rows it makes itself.
const now = new Date(Date.UTC(1950, 0, 1) + randomInt(7000) * DAY)
const ago = (ms: number) => new Date(now.getTime() - ms)

const { call } = testApp()
let orgId: string
let ann: Person
let bob: Person
let place: Place

beforeAll(async () => {
  const founder = await createUser(uniqueEmail('admin'))
  orgId = (await createOrg(founder.id)).orgId
  ann = await addMember(orgId, 'member')
  bob = await addMember(orgId, 'member')
  await sql`update memberships set can_manage_projects = true where id = ${bob.membershipId}`
})
beforeEach(async () => {
  const project = await addProject(orgId, ann, [[ann], [bob, 'manager']], ann)
  place = { orgId, projectId: project.id, taskId: project.task }
  await sql`delete from task_updates where project_id = ${project.id}`
})

const send = (by: Person, data: string) =>
  call(
    ...(['POST', '/sync/transactions', by.token] as const),
    {
      clientTxId: randomUUID(),
      ops: [
        {
          ...{ op: 'PUT', table: 'task_updates', id: randomUUID() },
          data: {
            ...{ org_id: orgId, project_id: place.projectId, task_id: place.taskId, data },
            author_membership_id: by.membershipId,
          },
        },
      ],
    },
    { 'x-client-schema': '1' },
  )
const applied = { status: 200, body: { applied: true } }
const refused = { status: 200, body: { applied: false, code: 'invalid' } }

const stored = () => sql<{ data: string; author: string | null }[]>`
  select data, author_membership_id as author from task_updates
  where task_id = ${place.taskId} order by created_at, id`
const history = async () => {
  const [row] = await sql<{ data: string }[]>`
    select data from description_history where task_id = ${place.taskId}`
  return row?.data
}
const versions = () => sql<{ id: string; authors: string[]; at: Date }[]>`
  select id, author_membership_ids as authors, at from description_versions
  where task_id = ${place.taskId} order by at`
const lost = () => sql`select text, line, author_membership_id as author, at
  from description_lost_text where task_id = ${place.taskId}`
const words = (...rows: string[]) => everTyped(rows).join('|')
const shown = async () => plainText(loadDescription(await rowsOf(place.taskId)))
const formats = (...rows: string[]) => textOf(loadDescription(rows)).toDelta() as unknown
/** Stores a row and compacts two hours later, which is `at`. */
const writeAndCompact = async (data: string, at = now) => {
  await store(place, ann, data, new Date(at.getTime() - 2 * HOUR))
  await compactUpdates(sql, at)
}
/** Makes what was sent through the write API old enough, and compacts. */
const compactNow = async () => {
  await sql`update task_updates set created_at = ${ago(2 * HOUR)} where task_id = ${place.taskId}`
  await compactUpdates(sql, now)
}
/** How the version looks that was made last. */
const lastVersion = async () => {
  const [row] = await sql<{ snapshot: Uint8Array }[]>`select snapshot from description_versions
    where task_id = ${place.taskId} order by at desc limit 1`
  return plainText(asSeen((await history())!, row!.snapshot))
}

describe('what is compacted', () => {
  it('is a description with a row older than an hour', async () => {
    await store(place, ann, openWith([]).type('Hello'), ago(59 * MINUTE))
    await compactUpdates(sql, now)
    expect((await stored()).map((row) => row.author)).toEqual([ann.membershipId])
    expect(await history()).toBeUndefined()

    await compactUpdates(sql, new Date(now.getTime() + 2 * MINUTE))
    expect((await stored()).map((row) => row.author)).toEqual([null])
    expect(await shown()).toBe('Hello')
  })

  it('is one with over 50 rows older than a minute', async () => {
    const text = openWith([])
    for (let n = 0; n < 50; n++) await store(place, ann, text.type(`${n} `), ago(2 * MINUTE))
    await store(place, ann, text.type('last'), ago(MINUTE / 2))
    await compactUpdates(sql, now)
    expect(await stored()).toHaveLength(51)
    const before = await shown()
    await compactUpdates(sql, new Date(now.getTime() + MINUTE))
    expect(await stored()).toHaveLength(1)
    expect(await shown()).toBe(before)
  })

  it('is not one that was compacted and has nothing new', async () => {
    await writeAndCompact(openWith([]).type('Hello'))
    const before = await stored()
    await compactUpdates(sql, new Date(now.getTime() + DAY))
    expect(await stored()).toEqual(before)
    expect(await versions()).toHaveLength(1)
  })

  it('is each description by itself, although another one fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const broken = place
      const row = openWith([]).type('Hello')
      await store(broken, ann, row, ago(2 * HOUR))
      // Without this history, what is left would replace it.
      await sql`insert into description_history (task_id, org_id, project_id, data)
        values (${broken.taskId}, ${orgId}, ${broken.projectId}, 'BBB=')`
      const [other] = await sql`insert into tasks
          (id, org_id, project_id, number, title, status_id, position, created_by_membership_id)
        select ${randomUUID()}, org_id, project_id, 0, 'Other', status_id, 'Z',
          created_by_membership_id from tasks where id = ${place.taskId} returning id`
      place = { ...place, taskId: other!.id }
      await writeAndCompact(openWith([]).type('Other'))
      expect((await stored()).map((one) => one.author)).toEqual([null])
      place = broken
      expect(await stored()).toEqual([{ data: row, author: ann.membershipId }])
      expect(await history()).toBe('BBB=')
      expect(log.mock.calls.filter(([text]) => String(text).includes(place.taskId))).toHaveLength(1)
    } finally {
      log.mockRestore()
      await sql`delete from tasks where project_id = ${place.projectId}`
    }
  })
})

describe('text that would be lost in one row', () => {
  it('is not accepted by the write API', async () => {
    const { start, nested } = hangingRows()
    expect(await send(ann, start)).toEqual(applied)
    expect(await send(bob, nested)).toEqual(refused)
  })

  it('stays when it was stored before: nothing changes, it is reported, and others go on', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const broken = place
      for (const row of hangingRows().all) await store(broken, ann, row, ago(2 * HOUR))
      const before = await stored()
      expect(await shown()).toBe('Start. !Important.')
      const project = await addProject(orgId, ann, [[ann]])
      await sql`delete from task_updates where project_id = ${project.id}`
      place = { orgId, projectId: project.id, taskId: project.task }
      await writeAndCompact(openWith([]).type('Other'))
      expect((await stored()).map((one) => one.author)).toEqual([null])

      place = broken
      expect(await stored()).toEqual(before)
      expect(await history()).toBeUndefined()
      expect(await versions()).toHaveLength(0)
      const reports = log.mock.calls.filter(([text]) => String(text).includes(place.taskId))
      expect(reports).toHaveLength(1)
      expect(String(reports[0]![1])).toContain('loses text')
    } finally {
      log.mockRestore()
      await sql`delete from tasks where project_id = ${place.projectId}`
    }
  })
})

describe('after compaction', () => {
  it('devices have no deleted text, and the history has every word, also after more rounds', async () => {
    const text = openWith([])
    await store(place, ann, text.type('alpha bravo'), ago(3 * HOUR))
    await writeAndCompact(text.cut(0, 6))
    for (const [n, word] of ['charlie', 'delta', 'echo'].entries()) {
      const at = new Date(now.getTime() + (n + 1) * DAY)
      await store(place, ann, text.type(` ${word}`), new Date(at.getTime() - 3 * HOUR))
      await writeAndCompact(text.cut(text.doc.getText('lines').length - 3, 3), at)
    }
    const rows = await stored()
    expect(rows).toHaveLength(1)
    expect(plainText(loadDescription([rows[0]!.data]))).toBe('bravo char de e')
    for (const gone of ['alpha', 'lie', 'lta', 'cho']) expect(words(rows[0]!.data)).not.toContain(gone)
    const all = words((await history())!)
    for (const word of ['alpha ', 'bravo', ' charlie', ' delta', ' echo']) expect(all).toContain(word)
  })

  it('a version is what was there, with who wrote since the last one', async () => {
    const hers = openWith([])
    await store(place, ann, hers.type('alpha'), ago(3 * HOUR))
    await writeAndCompact(hers.edit((t) => t.format(0, 5, { bold: true })))
    expect(await lastVersion()).toBe('alpha')
    const saved = (await rowsOf(place.taskId))[0]!
    const his = openWith([saved])
    const later = new Date(now.getTime() + DAY)
    await store(place, bob, his.cut(0, 3), now)
    await store(place, bob, his.type(' zulu'), now)
    await compactUpdates(sql, later)

    const [first, second] = await versions()
    expect(first).toMatchObject({ authors: [ann.membershipId], at: now })
    expect(second).toMatchObject({ authors: [bob.membershipId], at: later })
    expect(await lastVersion()).toBe('ha zulu')
    const [row] = await sql`select snapshot from description_versions where id = ${first!.id}`
    const seen = asSeen((await history())!, row!.snapshot as Uint8Array)
    expect(textOf(seen).toDelta()).toEqual(formats(saved))
  })

  it('late rows of somebody who was offline give what they would have given', async () => {
    const start = openWith([]).type('alpha bravo charlie')
    expect(await send(ann, start)).toEqual(applied)
    const [hers, his] = [openWith([start]), openWith([start])]
    const late = [his.type('zulu ', 6), his.cut(0, 3), his.edit((t) => t.format(8, 4, { bold: true }))]
    const online = [hers.cut(6, 6), hers.type('!')]
    for (const row of online) expect(await send(ann, row)).toEqual(applied)
    await compactNow()
    expect(await stored()).toHaveLength(1)
    for (const row of late) expect(await send(bob, row)).toEqual(applied)
    const whole = formats(start, ...online, ...late)
    expect(formats(...(await rowsOf(place.taskId)))).toEqual(whole)
    await compactNow()
    expect(formats(...(await rowsOf(place.taskId)))).toEqual(whole)
    expect(await stored()).toHaveLength(1)
  })

  it('a row that waits for a missing one still does', async () => {
    const text = openWith([])
    const [first, missing, waiting] = [text.type('one'), text.type(' two'), text.type(' three')]
    await store(place, ann, first, ago(3 * HOUR))
    await writeAndCompact(waiting)
    expect(await shown()).toBe('one')
    await writeAndCompact(missing, new Date(now.getTime() + DAY))
    expect(await shown()).toBe('one two three')
  })

  it('is no edit: nothing in the history of the task, and nobody is told', async () => {
    const count = async () => {
      const [row] = await sql`select
        (select count(*)::int from task_events where task_id = ${place.taskId}) as events,
        (select count(*)::int from notifications where task_id = ${place.taskId}) as told`
      return row
    }
    const text = openWith([])
    await store(place, ann, text.edit((t) => t.insertEmbed(0, { m: bob.membershipId, n: 'Bob' })), ago(2 * HOUR))
    const before = await count()
    // More than people may send at once.
    for (let n = 0; n < 3; n++) await store(place, ann, text.type('x'.repeat(200_000)), ago(2 * HOUR))
    await compactUpdates(sql, now)
    const [row] = await stored()
    expect(row!.data.length).toBeGreaterThan(349_528)
    expect(await count()).toEqual(before)
  })

  it('no row is lost that comes at the same moment', async () => {
    const text = openWith([])
    await store(place, ann, text.type('one'), ago(2 * HOUR))
    const next = text.type(' two')
    const [answer] = await overlap(orgId, 2, () => Promise.all([send(ann, next), compactUpdates(sql, now)]))
    expect(answer).toEqual(applied)
    expect(await shown()).toBe('one two')
    await compactNow()
    expect(await shown()).toBe('one two')
    expect(words((await history())!)).toBe('one two')
  })

  it('two runs at once compact once', async () => {
    await store(place, ann, openWith([]).type('one'), ago(2 * HOUR))
    await overlap(orgId, 2, () => Promise.all([compactUpdates(sql, now), compactUpdates(sql, now)]))
    expect(await versions()).toHaveLength(1)
    expect(await stored()).toHaveLength(1)
  })
})

describe('the write API after compaction', () => {
  it('still knows whose client id it is', async () => {
    const text = openWith([])
    expect(await send(ann, text.type('Hello'))).toEqual(applied)
    await compactNow()
    const next = text.type(' world')
    expect(await send(bob, next)).toEqual(refused)
    expect(await send(ann, next)).toEqual(applied)
    await compactNow()
    expect(await send(bob, text.type('!'))).toEqual(refused)
    const clients = await sql`select client_id, membership_id from description_clients
      where task_id = ${place.taskId}`
    expect([...clients]).toEqual([
      { client_id: String(text.doc.clientID), membership_id: ann.membershipId },
    ])
  })

  it('gives a client id to whoever used it first', async () => {
    const text = openWith([])
    await store(place, ann, text.type('Hello'), ago(3 * HOUR))
    await store(place, bob, text.type(' from Bob'), ago(2 * HOUR))
    await compactUpdates(sql, now)
    expect(await send(bob, text.type('!'))).toEqual(refused)
  })

  it('counts the copies that undo left as before, neither twice nor from zero', async () => {
    const size = 100_000
    /** Text, and as much again that says it is a copy of it: what an undo sends. */
    const undone = (length: number, client: number) => {
      const doc = new Y.Doc()
      doc.clientID = client
      let row = ''
      doc.on('update', (update: Uint8Array) => (row = encodeRow(update)))
      doc.transact(() => {
        textOf(doc).insert(0, 'x'.repeat(2 * length))
        const from = `${client.toString(36)}.${length.toString(36)}`
        doc.getMap('copies').set(from, [length, client, 0])
      })
      return row
    }
    const parts = MOST_COPIES / size
    for (let n = 1; n < parts; n++) await store(place, ann, undone(size, n), ago(2 * HOUR))
    const before = await rowsOf(place.taskId)
    for (let round = 0; round < 2; round++) {
      await compactNow()
      await store(place, ann, openWith([]).type('more'), ago(2 * HOUR))
    }
    await compactNow()
    expect(before).toHaveLength(parts - 1)
    expect(await stored()).toHaveLength(1)

    expect(await send(ann, undone(size + 1, 1001))).toEqual(refused)
    expect(await send(ann, undone(size, 1002))).toEqual(applied)
    await compactNow()
    expect(await send(ann, undone(1, 1003))).toEqual(refused)
    expect(await send(ann, openWith([]).type('Typing goes on'))).toEqual(applied)
  }, 60_000)
})

describe('lost text', () => {
  /** An app that keeps each line as a text of its own: Ann replaces one while Bob types in it. */
  function replaced(typed: string) {
    const doc = new Y.Doc()
    doc.getArray('older').insert(0, [new Y.Text('golf hotel')])
    const start = encodeDoc(doc)
    const edit = (change: (list: Y.Array<Y.Text>) => void) => {
      const own = new Y.Doc()
      Y.applyUpdate(own, Buffer.from(start, 'base64'))
      let row = ''
      own.on('update', (update: Uint8Array) => (row = encodeRow(update)))
      own.transact(() => change(own.getArray('older')))
      return row
    }
    return {
      start,
      copy: edit((list) => {
        list.delete(0, 1)
        list.insert(0, [new Y.Text('golf hotel')])
      }),
      typed: edit((list) => list.get(0).insert(10, typed)),
    }
  }

  it('has its line, when that was replaced since the last time', async () => {
    const { start, copy, typed } = replaced(' zulu')
    for (const row of [start, copy]) await store(place, ann, row, ago(3 * HOUR))
    await store(place, bob, typed, ago(2 * HOUR))
    await compactUpdates(sql, now)
    expect(await lost()).toMatchObject([{ text: ' zulu', line: 'golf hotel zulu' }])
  })

  it('is recorded once, with who wrote it and when', async () => {
    const { start, copy, typed } = replaced(' zulu')
    await store(place, ann, start, ago(4 * HOUR))
    await store(place, ann, copy, ago(3 * HOUR))
    await compactUpdates(sql, now)
    expect(await lost()).toHaveLength(0)
    const later = new Date(now.getTime() + DAY)
    await store(place, bob, typed, now)
    await compactUpdates(sql, later)
    // The line was deleted before the last compaction. Kept here, it would outlive its 90 days.
    const want = { text: ' zulu', line: ' zulu', author: bob.membershipId, at: later }
    expect([...(await lost())]).toEqual([want])

    await writeAndCompact(openWith([]).type('More'), new Date(later.getTime() + DAY))
    expect(await lost()).toHaveLength(1)
  })

  it('can have characters that the database cannot store', async () => {
    const { start, copy, typed } = replaced(' a\0b\ud83d')
    for (const row of [start, copy]) await store(place, ann, row, ago(3 * HOUR))
    await store(place, bob, typed, ago(2 * HOUR))
    await compactUpdates(sql, now)
    expect(await stored()).toHaveLength(1)
    expect((await lost())[0]!.text).toMatch(/^ a\ufffdb/)
  })
})

describe('ageHistory', () => {
  const day = (n: number) => ago(-n * DAY)

  it('removes text 90 days after it was deleted, and nothing else', async () => {
    const text = openWith([])
    await store(place, ann, text.type('alpha bravo charlie'), ago(3 * HOUR))
    await writeAndCompact(text.cut(0, 6), day(0))
    await writeAndCompact(text.cut(0, 6), day(2))
    const [device] = await rowsOf(place.taskId)
    const all = (await history())!

    await ageHistory(sql, day(89))
    expect(await history()).toBe(all)
    expect(await versions()).toHaveLength(2)

    // 91 days after the first deletion, 89 after the second. Nobody edits it any more.
    await ageHistory(sql, day(91))
    expect(words((await history())!)).toBe('bravo charlie')
    expect((await versions()).map((one) => one.at)).toEqual([day(2)])
    expect(await lastVersion()).toBe('charlie')
    expect(await rowsOf(place.taskId)).toEqual([device])

    await ageHistory(sql, day(93))
    expect(words((await history())!)).toBe('charlie')
    expect(await versions()).toHaveLength(0)
    expect(await shown()).toBe('charlie')
  })

  it('catches up when it did not run for long', async () => {
    const text = openWith([])
    await store(place, ann, text.type('alpha bravo charlie'), ago(3 * HOUR))
    await writeAndCompact(text.cut(0, 6), day(0))
    await writeAndCompact(text.cut(0, 6), day(2))
    await ageHistory(sql, day(120))
    expect(words((await history())!)).toBe('charlie')
    expect(await versions()).toHaveLength(0)
  })

  it('leaves versions that still show the text, and late rows still fit', async () => {
    const start = openWith([]).type('alpha bravo charlie')
    const [hers, his] = [openWith([start]), openWith([start])]
    await store(place, ann, start, ago(3 * HOUR))
    await writeAndCompact(hers.cut(0, 6), day(0))
    await writeAndCompact(hers.type('!'), day(50))
    await writeAndCompact(hers.cut(0, 6), day(60))
    await ageHistory(sql, day(100))
    const [version] = await versions()
    expect(version!.at).toEqual(day(50))
    const [row] = await sql`select snapshot from description_versions where id = ${version!.id}`
    expect(plainText(asSeen((await history())!, row!.snapshot as Uint8Array))).toBe('bravo charlie!')

    await writeAndCompact(his.type(' zulu', 5), day(101))
    expect(await shown()).toBe(' zulucharlie!')
    expect(words((await history())!)).not.toContain('alpha')
    expect(words((await history())!)).toContain('bravo')
  })

  it('removes old lost text, and goes on when one history cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await writeAndCompact(openWith([]).type('Hello'), day(0))
      for (const at of [day(0), day(5)]) {
        await sql`insert into description_lost_text (org_id, project_id, task_id, text, at)
          values (${orgId}, ${place.projectId}, ${place.taskId}, 'zulu', ${at})`
      }
      await ageHistory(sql, day(92))
      expect((await lost()).map((one) => one.at)).toEqual([day(5)])

      await sql`update description_history set data = 'BBB=' where task_id = ${place.taskId}`
      await sql`insert into description_versions
          (org_id, project_id, task_id, snapshot, author_membership_ids, at)
        values (${orgId}, ${place.projectId}, ${place.taskId},
          ${Buffer.from(snapshotOf(openWith([]).type('x')))}, '{}', ${day(5)})`
      await ageHistory(sql, day(100))
      expect(await history()).toBe('BBB=')
      expect(await versions()).toHaveLength(1)
      expect(log.mock.calls.filter(([text]) => String(text).includes(place.taskId))).toHaveLength(1)
    } finally {
      log.mockRestore()
      await sql`delete from tasks where project_id = ${place.projectId}`
    }
  })
})

describe('startEvery', () => {
  it('starts no run while another one is going on', async () => {
    vi.useFakeTimers()
    try {
      let finish = () => {}
      const job = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
      const stop = startEvery(MINUTE, 'Testing', job)
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(job).toHaveBeenCalledTimes(1)
      finish()
      await vi.advanceTimersByTimeAsync(MINUTE)
      expect(job).toHaveBeenCalledTimes(2)
      stop()
      finish()
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(job).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
