import { MAX_TRANSACTION_OPS } from '@graphbrain/domain'
import { describe, expect, it } from 'vitest'
import { addDepartment, device, queued, rootPage } from '../../test/db'
import {
  nextUpload,
  pendingChanges,
  rescueQueue,
  restoreQueue,
  setAside,
  TooLargeError,
  writeChanges,
} from './queue'

describe('writeChanges', () => {
  it('keeps one transaction together and returns the result', async () => {
    const db = (await device()).open()
    const result = await writeChanges(db, async (tx) => {
      for (const id of ['a', 'b']) {
        await tx.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [id, 'o', 'n'])
      }
      return 7
    })
    expect(result).toBe(7)
    expect(await pendingChanges(db)).toBe(1)
    expect((await nextUpload(db))!.body.ops.map((op) => op.id)).toEqual(['a', 'b'])
  })

  it.each([
    ['operations', MAX_TRANSACTION_OPS + 1, 'n'],
    ['bytes', 11, 'é'.repeat(50_000)],
  ])('saves nothing when a change has too many %s', async (_, count, name) => {
    const db = (await device()).open()
    const write = writeChanges(db, async (tx) => {
      for (let i = 0; i < count; i += 1) {
        await tx.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [`${i}`, 'o', name])
      }
    })
    await expect(write).rejects.toBeInstanceOf(TooLargeError)
    expect(await queued(db)).toEqual([])
    expect(await db.getAll('select * from departments')).toEqual([])
  })

  it('accepts exactly the most operations the server takes', async () => {
    const db = (await device()).open()
    await writeChanges(db, async (tx) => {
      for (let i = 0; i < MAX_TRANSACTION_OPS; i += 1) {
        await tx.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [`${i}`, 'o', 'n'])
      }
    })
    expect(await queued(db)).toHaveLength(MAX_TRANSACTION_OPS)
  })
})

describe('nextUpload', () => {
  it('gives a transaction the same id after a restart, and every other one a new id', async () => {
    const disk = await device()
    const db = disk.open()
    await addDepartment(db, 'a')
    await addDepartment(db, 'b')
    const first = (await nextUpload(db))!
    await db.close()

    const again = disk.open()
    await again.init()
    const retried = (await nextUpload(again))!
    expect(retried.body).toEqual(first.body)
    await retried.complete()
    const second = (await nextUpload(again))!
    expect(second.body.ops[0]!.id).toBe('b')
    expect(second.body.clientTxId).not.toBe(first.body.clientTxId)
    await second.complete()
    expect(await nextUpload(again)).toBeNull()
    expect(await again.getAll('select * from upload_ids')).toEqual([])
  })
})

describe('setAside', () => {
  it('unblocks the queue and keeps what was typed', async () => {
    const db = (await device()).open()
    await addDepartment(db, 'a', 'Typed by hand')
    await addDepartment(db, 'b')
    const upload = (await nextUpload(db))!
    await setAside(db, upload, 'too_large')
    expect(await queued(db)).toEqual(['b'])
    const [kept] = await db.getAll<{ reason: string; payload: string }>('select * from unsent_changes')
    expect(kept!.reason).toBe('too_large')
    expect(JSON.parse(kept!.payload)).toEqual(upload.body)
    expect(kept!.payload).toContain('Typed by hand')
  })
})

describe('rescueQueue and restoreQueue', () => {
  it('moves transactions, their ids and set-aside changes to a new database', async () => {
    const disk = await device()
    const old = disk.open('old.db')
    await addDepartment(old, 'aside')
    await setAside(old, (await nextUpload(old))!, 'invalid')
    await writeChanges(old, async (tx) => {
      await tx.execute("insert into departments (id, org_id, name) values ('a', 'o', 'n')")
      await tx.execute("update departments set name = 'm' where id = 'a'")
    })
    await addDepartment(old, 'b')
    await old.execute(`insert into pending_files (id, org_id, name, size, error, created_at)
      values ('file', 'o', 'plan.pdf', 5, 'No.', '2026-12-01')`)
    const [file] = await old.getAll('select * from pending_files')
    const sent = (await nextUpload(old))!.body // perhaps applied, but never confirmed

    const fresh = disk.open('new.db')
    await fresh.init()
    await restoreQueue(fresh, await rescueQueue(old))
    const moved = (await nextUpload(fresh))!
    expect(moved.body).toEqual(sent)
    await moved.complete()
    await addDepartment(fresh, 'c')
    const next = (await nextUpload(fresh))!
    expect(next.body.ops.map((op) => op.id)).toEqual(['b'])
    expect(await fresh.getAll('select reason from unsent_changes')).toEqual([{ reason: 'invalid' }])
    expect(await fresh.getAll('select * from pending_files')).toEqual([file])
    expect(await queued(fresh)).toEqual(['b', 'c'])
  })
  it('loses nothing in a database from before there were files', async () => {
    const old = (await device()).open()
    await addDepartment(old, 'a')
    await old.execute('drop view pending_files')
    await old.execute('drop table ps_data_local__pending_files')
    expect(await rescueQueue(old)).toMatchObject({ files: [], lost: false })
  })

  it.each(['upload_ids', 'unsent_changes', 'pending_files'])('keeps the queue when only %s is damaged', async (table) => {
    const disk = await device()
    const old = disk.open('old.db')
    await addDepartment(old, 'a')
    const page = await rootPage(old, `ps_data_local__${table}`)
    await old.close()
    await disk.damage('old.db', [page])
    const again = disk.open('old.db')
    await again.init()
    const rescued = await rescueQueue(again)
    expect(rescued.lost).toBe('partly')
    const fresh = disk.open('new.db')
    await restoreQueue(fresh, rescued)
    expect(await queued(fresh)).toEqual(['a'])
  })

  it('keeps the changes around a damaged page, and never queues half of one', async () => {
    const disk = await device()
    const old = disk.open('old.db')
    const ids = Array.from({ length: 60 }, (_, n) => `d${String(n).padStart(2, '0')}`)
    for (let n = 0; n < ids.length; n += 2) {
      await writeChanges(old, async (tx) => {
        for (const id of ids.slice(n, n + 2)) {
          await tx.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [
            id,
            'o',
            'x'.repeat(300),
          ])
        }
      })
    }
    const pages = await old.getAll<{ pageno: number }>(
      "select pageno from dbstat where name = 'ps_crud' and pagetype = 'leaf' order by path",
    )
    expect(pages.length).toBeGreaterThan(3)
    await old.close()
    await disk.damage('old.db', [pages[2]!.pageno])
    const again = disk.open('old.db')
    await again.init()
    const rescued = await rescueQueue(again)
    expect(rescued.lost).toBe('partly')

    const fresh = disk.open('new.db')
    await restoreQueue(fresh, rescued)
    const kept = await queued(fresh)
    expect(kept).toEqual(expect.arrayContaining(['d00', 'd01', 'd58', 'd59']))
    expect(kept.length % 2).toBe(0)
    for (const id of kept) {
      const n = ids.indexOf(id)
      expect(kept).toContain(ids[n % 2 ? n - 1 : n + 1])
    }
    // What was next to the gap may be half a change: shown to its author, not sent.
    const aside = await fresh.getAll<{ reason: string; payload: string }>('select * from unsent_changes')
    expect(aside.length).toBeGreaterThan(0)
    expect(aside.every(({ reason }) => reason === 'incomplete')).toBe(true)
    expect(JSON.parse(aside[0]!.payload).ops[0].data.name).toBe('x'.repeat(300))
  })

  it('lists a change once when the app closed while setting it aside, next to a damaged row', async () => {
    const disk = await device()
    const old = disk.open('old.db')
    await addDepartment(old, 'a')
    await addDepartment(old, 'b')
    const upload = (await nextUpload(old))!
    const closed = new Error('the app closed')
    const complete = () => Promise.reject(closed)
    await expect(setAside(old, { ...upload, complete }, 'invalid')).rejects.toBe(closed)
    await old.execute("update ps_crud set data = 'damaged' where data ->> 'id' = 'b'")

    const rescued = await rescueQueue(old)
    expect(rescued.lost).toBe('partly')
    const fresh = disk.open('new.db')
    await restoreQueue(fresh, rescued)
    expect(await fresh.getAll('select id, reason, payload from unsent_changes')).toEqual([
      { id: upload.body.clientTxId, reason: 'invalid', payload: upload.json },
    ])
    expect(await queued(fresh)).toEqual([])
  })

  it('says when nothing could be read', async () => {
    const disk = await device()
    const old = disk.open('old.db')
    await addDepartment(old, 'a')
    const page = await rootPage(old, 'ps_crud')
    await old.close()
    await disk.damage('old.db', [page])
    const again = disk.open('old.db')
    await again.init()
    expect(await rescueQueue(again)).toMatchObject({ lost: 'all', queue: [] })
  })
})
