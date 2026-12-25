import { writeFile } from 'node:fs/promises'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  API_URL,
  AUTH_URL,
  fakeBackend,
  grant,
  memoryLocks,
  memoryStorage,
  memoryTokenStore,
} from '../../test/backend'
import { addDepartment, device, queued } from '../../test/db'
import { createStore } from './browser'
import { DataClient } from './client'
import { dbFilename } from './db'
import { nextUpload } from './queue'
import { Session } from './session'
import type { SyncState } from './status'

const clients: DataClient[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.stop()))
})

/** One browser. Each `tab` shares its files, storage and locks. */
async function setup() {
  const disk = await device()
  const backend = fakeBackend('ann')
  backend.uploadsDown = true // the queue stays as the tests leave it
  const clock = { now: Date.now() }
  const tokens = memoryTokenStore()
  const storage = memoryStorage()
  const lock = memoryLocks()
  const removed: string[] = []
  function tab() {
    const session = new Session({
      authUrl: AUTH_URL,
      publishableKey: 'key',
      tokens,
      storage,
      now: () => clock.now,
      fetch: backend.fetch,
      lock,
    })
    const client = new DataClient({
      session,
      config: {
        supabaseUrl: AUTH_URL,
        publishableKey: 'key',
        apiUrl: API_URL,
        powerSyncUrl: 'http://127.0.0.1:9', // nothing listens there
      },
      syncState: createStore<SyncState>({ kind: 'syncing' }),
      open: (userId, generation) => disk.open(dbFilename(userId, generation)),
      remove: async (file) => {
        removed.push(file)
        await disk.remove(file)
        return true
      },
      removeAll: async () => {},
      storageStatus: async () => 'persistent',
      fetch: backend.fetch,
      lock,
    })
    clients.push(client)
    return { session, client }
  }
  return { ...tab(), tab, disk, backend, clock, removed }
}

function openDb(client: DataClient): CommonPowerSyncDatabase {
  const state = client.state.get()
  if (state.phase !== 'open') throw new Error(`not open but ${state.phase}`)
  return state.db
}

describe('DataClient', () => {
  it('opens nothing until somebody signs in', async () => {
    const { client, session } = await setup()
    await client.start()
    expect(client.state.get()).toEqual({ phase: 'signed_out' })
    await session.adopt(grant('ann'))
    await vi.waitFor(() => expect(client.state.get().phase).toBe('open'))
  })

  it.each([
    ['an expired token', 2, false],
    ['more than 14 days without contact', 15 * 24, true],
  ])('opens the local data offline with %s', async (_, hours, signInNeeded) => {
    const { client, session, tab, backend, clock } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    await client.stop()

    backend.refresh = () => 'offline'
    clock.now += hours * 60 * 60 * 1000
    const { client: restarted } = tab()
    await restarted.start()
    expect(restarted.state.get()).toMatchObject({ phase: 'open', signInNeeded })
    expect(await openDb(restarted).getAll('select id from departments')).toEqual([{ id: 'a' }])
    expect(await queued(openDb(restarted))).toEqual(['a'])
  })

  it('keeps the data and the queue when the sign-in is refused, and carries on after signing in', async () => {
    const { client, session } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const db = openDb(client)
    await addDepartment(db, 'a')
    await session.requireSignIn('ann')
    await vi.waitFor(() => expect(client.state.get()).toMatchObject({ signInNeeded: true }))
    await vi.waitFor(() =>
      expect(client.syncState.get()).toEqual({ kind: 'attention', count: 1 }),
    )
    expect(await queued(db)).toEqual(['a'])
    await session.adopt(grant('ann'))
    await vi.waitFor(() => expect(client.state.get()).toMatchObject({ signInNeeded: false }))
    expect(openDb(client)).toBe(db)
  })
})

describe('signOut', () => {
  it('deletes nothing while changes wait and nobody chose to discard them', async () => {
    const { client, session } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const db = openDb(client)
    await addDepartment(db, 'a')
    await addDepartment(db, 'b')
    expect(await client.signOut({ discardPending: false })).toEqual({ done: false, pending: 2 })
    expect(await queued(db)).toEqual(['a', 'b'])
    expect(await db.getAll('select id from departments')).toHaveLength(2)
    expect(session.account?.userId).toBe('ann')
    expect(client.state.get().phase).toBe('open')
  })

  it('counts changes that were set aside, until they are dismissed', async () => {
    const { client, session } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const db = openDb(client)
    await db.execute("insert into unsent_changes (id, reason) values ('x', 'invalid')")
    expect(await client.signOut({ discardPending: false })).toEqual({ done: false, pending: 1 })
    await db.execute("update unsent_changes set dismissed_at = 'now'")
    expect(await client.signOut({ discardPending: false })).toEqual({ done: true, pending: 0 })
  })

  it('leaves nothing for the next person', async () => {
    const { client, session, removed, disk } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    expect(await client.signOut({ discardPending: true })).toEqual({ done: true, pending: 1 })
    expect(client.state.get()).toEqual({ phase: 'signed_out' })
    expect(session.account).toBeNull()
    expect(removed).toContain(dbFilename('ann', 0))

    await session.adopt(grant('bob'))
    await vi.waitFor(() => expect(client.state.get().phase).toBe('open'))
    const bobs = openDb(client)
    expect(await bobs.getAll('select id from departments')).toEqual([])
    expect(await queued(bobs)).toEqual([])
    // Even if deleting the file had failed.
    const anns = disk.open(dbFilename('ann', 0))
    expect(await anns.getAll('select id from departments')).toEqual([])
    expect(await queued(anns)).toEqual([])
  })

  it('clears the rows also when the file cannot be deleted', async () => {
    const { client, session, disk } = await setup()
    disk.remove = async () => {}
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    await client.signOut({ discardPending: true })
    const anns = disk.open(dbFilename('ann', 0))
    expect(await anns.getAll('select id from departments')).toEqual([])
    expect(await anns.getAll('select * from upload_ids')).toEqual([])
    expect(await queued(anns)).toEqual([])
  })

  it('deletes the file when its rows cannot be cleared, and never claims more than it did', async () => {
    const { client, session, disk, removed } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const breakDb = () => {
      openDb(client).disconnectAndClear = async () => {
        throw new Error('disk I/O error')
      }
    }
    breakDb()
    expect(await client.signOut({ discardPending: false })).toEqual({ done: true, pending: 0 })
    expect(removed).toContain(dbFilename('ann', 0))
    expect(client.state.get()).toEqual({ phase: 'signed_out' })

    await session.adopt(grant('ann'))
    await vi.waitFor(() => expect(client.state.get().phase).toBe('open'))
    breakDb()
    disk.remove = async () => {
      throw new Error('in use')
    }
    await expect(client.signOut({ discardPending: false })).rejects.toThrow('could not be deleted')
    expect(session.account).toBeNull()
  })

  it('closes the other tabs too', async () => {
    const { client, session, tab } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const other = tab()
    await other.client.start()
    await client.signOut({ discardPending: false })
    const events = new EventTarget()
    other.session.followOtherTabs(events)
    events.dispatchEvent(Object.assign(new Event('storage'), { key: 'graphbrain.account' }))
    await vi.waitFor(() => expect(other.client.state.get()).toEqual({ phase: 'signed_out' }))
  })
})

describe('a damaged database', () => {
  /** The same as `disk.open`, but the first database of that name fails with `message`. */
  function breakFirst(open: (file?: string) => CommonPowerSyncDatabase, message: string) {
    let broken = false
    return (file?: string) => {
      const db = open(file)
      if (broken) return db
      broken = true
      const init = db.init.bind(db)
      db.init = async () => {
        await init()
        throw new Error(message)
      }
      return db
    }
  }

  it('is replaced, with the queue and its transaction ids kept', async () => {
    const { client, session, disk, removed, tab } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    const sent = (await nextUpload(openDb(client)))!.body
    await client.stop()

    disk.open = breakFirst(disk.open, 'database disk image is malformed') as typeof disk.open
    const again = tab()
    await again.client.start()
    expect(again.client.state.get()).toMatchObject({ recovery: { queueLost: false } })
    expect((await nextUpload(openDb(again.client)))!.body).toEqual(sent)
    expect(again.session.account?.generation).toBe(1)
    expect(removed).toContain(dbFilename('ann', 0))
  })

  it('is replaced while the app runs when syncing finds the damage', async () => {
    const { client, session } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const db = openDb(client)
    await addDepartment(db, 'a')
    const sdk = db as unknown as {
      iterateListeners(fn: (listener: { statusChanged?: (status: unknown) => void }) => void): void
    }
    const downloadError = new Error('database disk image is malformed')
    sdk.iterateListeners((listener) => listener.statusChanged?.({ downloadError }))
    await vi.waitFor(() =>
      expect(client.state.get()).toMatchObject({ phase: 'open', recovery: { queueLost: false } }),
    )
    expect(openDb(client)).not.toBe(db)
    expect(await queued(openDb(client))).toEqual(['a'])
  })

  it('says so when the queue could not be read, and keeps the file until sign-out', async () => {
    const { client, session, disk, removed } = await setup()
    await session.adopt(grant('ann'))
    await writeFile(disk.path(dbFilename('ann', 0)), 'not SQLite at all '.repeat(1000))
    await client.start()
    expect(client.state.get()).toMatchObject({ phase: 'open', recovery: { queueLost: true } })
    expect(removed).not.toContain(dbFilename('ann', 0))
    await client.signOut({ discardPending: false })
    expect(removed).toContain(dbFilename('ann', 0))
  })

  it('is left alone when it only could not be opened', async () => {
    const { client, session, disk, removed } = await setup()
    await session.adopt(grant('ann'))
    disk.open = breakFirst(disk.open, 'The file is in use') as typeof disk.open
    await client.start()
    expect(client.state.get()).toMatchObject({ phase: 'failed' })
    expect(await client.signOut({ discardPending: false })).toMatchObject({ done: false })
    expect(removed).toEqual([])
    await client.retry()
    expect(client.state.get().phase).toBe('open')
  })
})
