import { MAX_TRANSACTION_OPS } from '@graphbrain/domain'
import { describe, expect, it } from 'vitest'
import { addDepartment, device, queued } from '../../test/db'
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
    const sent = (await nextUpload(old))!.body // perhaps applied, but never confirmed

    const fresh = disk.open('new.db')
    await fresh.init()
    await restoreQueue(fresh, (await rescueQueue(old))!)
    const moved = (await nextUpload(fresh))!
    expect(moved.body).toEqual(sent)
    await moved.complete()
    await addDepartment(fresh, 'c')
    const next = (await nextUpload(fresh))!
    expect(next.body.ops.map((op) => op.id)).toEqual(['b'])
    expect(await fresh.getAll('select reason from unsent_changes')).toEqual([{ reason: 'invalid' }])
    expect(await queued(fresh)).toEqual(['b', 'c'])
  })
})
