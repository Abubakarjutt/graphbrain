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
import { memoryBlobs } from '../../test/blobs'
import { addDepartment, device, queued, rootPage } from '../../test/db'
import { createStore } from './browser'
import { DataClient } from './client'
import { DamagedAgainError, dbFilename } from './db'
import { nextUpload, writeChanges } from './queue'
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
  const blobs = memoryBlobs()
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
        return !(await disk.list()).includes(file)
      },
      list: () => disk.list(),
      blobs: blobs.of,
      storageStatus: async () => 'persistent',
      fetch: backend.fetch,
      lock,
    })
    clients.push(client)
    return { session, client }
  }
  return { ...tab(), tab, disk, backend, clock, removed, storage, tokens, lock, blobs }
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

  it('opens the local data offline with an expired token', async () => {
    const { client, session, tab, backend, clock } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    await client.stop()

    backend.refresh = () => 'offline'
    clock.now += 2 * 60 * 60 * 1000
    const { client: restarted } = tab()
    await restarted.start()
    expect(restarted.state.get()).toMatchObject({ phase: 'open', signInNeeded: false })
    expect(await openDb(restarted).getAll('select id from departments')).toEqual([{ id: 'a' }])
    expect(await queued(openDb(restarted))).toEqual(['a'])
  })

  it('hides the data after 14 days without contact, and keeps the queue for the next sign-in', async () => {
    const { client, session, tab, clock, backend } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    backend.refresh = () => 'offline' // a new token would be contact
    clock.now += 14 * 24 * 60 * 60 * 1000
    await client.check()
    expect(client.state.get().phase).toBe('open')
    clock.now += 1
    await client.check() // while the app is open
    const locked = { phase: 'locked', userId: 'ann', email: 'ann@example.com' }
    expect(client.state.get()).toEqual(locked)
    await client.stop()

    const again = tab()
    await again.client.start()
    expect(again.client.state.get()).toEqual(locked)
    expect(await again.client.signOut({ discardPending: false })).toEqual({ done: false, pending: 1 })
    expect(again.client.state.get()).toEqual(locked)
    await again.session.adopt(grant('ann'))
    await vi.waitFor(() =>
      expect(again.client.state.get()).toMatchObject({ phase: 'open', signInNeeded: false }),
    )
    expect(await queued(openDb(again.client))).toEqual(['a'])
  })

  it('keeps the data and the queue when the sign-in is refused, and carries on after signing in', async () => {
    const { client, session } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const db = openDb(client)
    await addDepartment(db, 'a')
    await session.requireSignIn('ann', await session.accessToken('ann'))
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
  it.each(['bob', 'ann'])('leaves %s alone, who signed in after the question was asked', async (next) => {
    const { client, session, removed } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const asked = session.signInKey
    await session.clear()
    await session.adopt(grant(next))
    await vi.waitFor(() => expect(client.state.get()).toMatchObject({ phase: 'open', userId: next }))
    await addDepartment(openDb(client), 'theirs')
    removed.length = 0
    expect(await client.signOut({ discardPending: true, signIn: asked })).toEqual({ done: true, pending: 0 })
    expect(session.account?.userId).toBe(next)
    expect(await queued(openDb(client))).toEqual(['theirs'])
    expect(removed).toEqual([])
  })

  it('leaves a new sign-in alone when the question was about a record nobody could read', async () => {
    const { client, session, storage, lock } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    const record = storage.getItem('graphbrain.account')!
    storage.setItem('graphbrain.account', '{')
    // Another tab repairs it while this one waits for its turn.
    let release = () => {}
    const held = lock('databases', () => new Promise<void>((resolve) => (release = resolve)))
    const out = client.signOut({ discardPending: true, signIn: session.signInKey })
    await new Promise((resolve) => setTimeout(resolve, 50))
    storage.setItem('graphbrain.account', record)
    release()
    await held
    await out
    expect(session.account?.userId).toBe('ann')
    await client.retry()
    expect(await queued(openDb(client))).toEqual(['a'])
  })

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

  describe('with files of tasks', () => {
    async function withFile() {
      const context = await setup()
      const { client, session } = context
      await session.adopt(grant('ann'))
      await client.start()
      const db = openDb(client)
      await db.execute(`insert into memberships (id, org_id, user_id, role, status)
        values ('me', 'org', 'ann', 'member', 'active')`)
      await (await nextUpload(db))!.complete()
      await client.files!.add({ id: 't', org_id: 'org', project_id: 'p' }, new File(['x'], 'a.txt'))
      await context.blobs.of('bob').put('theirs', new Blob(['y']))
      return { ...context, db }
    }

    it('asks before one that is not uploaded is lost', async () => {
      const { client, db, blobs } = await withFile()
      await (await nextUpload(db))!.complete() // the row, but not the content
      expect(await client.signOut({ discardPending: false })).toEqual({ done: false, pending: 1 })
      expect(blobs.content.size).toBe(2)
      expect(await client.signOut({ discardPending: true })).toEqual({ done: true, pending: 1 })
      expect([...blobs.content.keys()]).toEqual(['bob/theirs'])
      expect(client.files).toBeNull()
    })

    it('deletes them later when that fails', async () => {
      const { client, blobs, tab } = await withFile()
      blobs.problems.clear = new Error('busy')
      await expect(client.signOut({ discardPending: true })).rejects.toThrow('could not be deleted')
      expect(client.state.get()).toEqual({ phase: 'signed_out' })
      expect(blobs.content.size).toBe(2)
      blobs.problems.clear = null
      await tab().client.start()
      expect([...blobs.content.keys()]).toEqual(['bob/theirs'])
    })

    it('never takes what the same person adds after signing in again', async () => {
      const { client, session, blobs, tab } = await withFile()
      blobs.problems.clear = new Error('busy')
      await client.signOut({ discardPending: true }).catch(() => {})
      await session.adopt(grant('ann'))
      await vi.waitFor(() => expect(client.state.get().phase).toBe('open'))
      await blobs.of('ann').put('new', new Blob(['z']))
      blobs.problems.clear = null
      await tab().client.start()
      expect([...blobs.content.keys()]).toContain('ann/new')
    })

    it('waits for one that another tab is keeping at this moment', async () => {
      const { client, blobs, lock } = await withFile()
      let release = () => {}
      const held = lock('files-ann', () => new Promise<void>((resolve) => (release = resolve)))
      const out = client.signOut({ discardPending: true })
      await new Promise((resolve) => setTimeout(resolve, 100))
      await blobs.of('ann').put('late', new Blob(['z']))
      release()
      await held
      await out
      expect([...blobs.content.keys()]).toEqual(['bob/theirs'])
    })

    it('hands out none while the data is locked', async () => {
      const { client, clock, backend } = await withFile()
      backend.refresh = () => 'offline'
      clock.now += 14 * 24 * 60 * 60 * 1000 + 1
      await client.check()
      expect(client.state.get().phase).toBe('locked')
      expect(client.files).toBeNull()
    })

    it('also when nobody can read whose they are', async () => {
      const { client, session, blobs, storage } = await withFile()
      storage.setItem('graphbrain.account', '{')
      await client.signOut({ discardPending: true, signIn: session.signInKey })
      expect([...blobs.content.keys()]).toEqual(['bob/theirs'])
    })

    it('keeps them when the app stops, and when the record of who is signed in is gone', async () => {
      const { client, blobs, storage, tab } = await withFile()
      await client.stop()
      storage.removeItem('graphbrain.account')
      const { client: next } = tab()
      await next.start()
      expect(next.state.get().phase).toBe('signed_out')
      expect(blobs.content.size).toBe(2)
    })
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

  it('never shows a closed database when the tokens cannot be deleted, and deletes them later', async () => {
    const { client, session, tab, tokens, disk } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const { clear } = tokens
    tokens.clear = async () => {
      throw new Error('the keychain is locked')
    }
    await expect(client.signOut({ discardPending: true })).rejects.toThrow('You are signed out, but')
    expect(client.state.get()).toEqual({ phase: 'signed_out' })
    expect(await disk.list()).toEqual([])
    expect(await tokens.get()).not.toBeNull()
    await client.stop()

    tokens.clear = clear
    await tab().client.start()
    expect(await tokens.get()).toBeNull()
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
      openDb(client).writeTransaction = async () => {
        throw new Error('disk I/O error')
      }
    }
    breakDb()
    expect(await client.signOut({ discardPending: false })).toEqual({ done: false, pending: null })
    expect(removed).toEqual([])
    expect(await client.signOut({ discardPending: true })).toMatchObject({ done: true })
    expect(removed).toContain(dbFilename('ann', 0))
    expect(client.state.get()).toEqual({ phase: 'signed_out' })

    await session.adopt(grant('ann'))
    await vi.waitFor(() => expect(client.state.get().phase).toBe('open'))
    breakDb()
    disk.remove = async () => {
      throw new Error('in use')
    }
    await expect(client.signOut({ discardPending: true })).rejects.toThrow('could not be deleted')
    expect(session.account).toBeNull()
  })

  it('keeps a change that another tab saves at the last moment', async () => {
    const { client, session, tab } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const other = tab()
    await other.client.start()
    const db = openDb(client)
    const late = () => addDepartment(openDb(other.client), 'late')
    const clear = db.disconnectAndClear.bind(db)
    db.disconnectAndClear = async (options) => {
      await late()
      await clear(options)
    }
    const write = db.writeTransaction.bind(db)
    db.writeTransaction = async (...args) => {
      db.writeTransaction = write
      await late()
      return write(...args) as never
    }
    expect(await client.signOut({ discardPending: false })).toEqual({ done: false, pending: 1 })
    expect(await queued(db)).toEqual(['late'])
    expect(session.account?.userId).toBe('ann')
  })

  it('never signs out the next person, who signed in while it waited', async () => {
    const { client, session, tab } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const other = tab()
    await other.client.start()
    const db = openDb(other.client)
    const get = db.get.bind(db)
    db.get = async (...args) => {
      db.get = get
      const result = await get(...args)
      await client.signOut({ discardPending: false })
      await session.adopt(grant('bob'))
      return result as never
    }
    await other.client.signOut({ discardPending: false })
    expect(session.account?.userId).toBe('bob')
  })

  it('makes later writes of a tab that has not noticed fail instead of losing them', async () => {
    const { client, session, tab } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const other = tab()
    await other.client.start()
    const db = openDb(other.client)
    expect(await client.signOut({ discardPending: false })).toEqual({ done: true, pending: 0 })
    await expect(
      writeChanges(db, (tx) => tx.execute("insert into departments (id, name) values ('a', 'n')")),
    ).rejects.toThrow('signed out')
  })

  it('lets the same person write again when the old file could not be deleted', async () => {
    const { client, session, disk } = await setup()
    disk.remove = async () => {}
    await session.adopt(grant('ann'))
    await client.start()
    await client.signOut({ discardPending: false })
    await session.adopt(grant('ann'))
    await vi.waitFor(() => expect(client.state.get().phase).toBe('open'))
    const db = openDb(client)
    await writeChanges(db, (tx) =>
      tx.execute("insert into departments (id, org_id, name) values ('a', 'o', 'n')"),
    )
    expect(await queued(db)).toEqual(['a'])
  })

  it('is finished by the next start when the app closed after clearing', async () => {
    const { client, session, tab, disk } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    session.clear = async () => {
      throw new Error('the app closed')
    }
    await expect(client.signOut({ discardPending: false })).rejects.toThrow('the app closed')
    const again = tab()
    await again.client.start()
    expect(again.client.state.get()).toEqual({ phase: 'signed_out' })
    expect(again.session.account).toBeNull()
    expect(await disk.list()).toEqual([])
  })

  /** The tab closes between clearing the rows and forgetting the account. */
  async function interruptedSignOut() {
    const all = await setup()
    await all.session.adopt(grant('ann'))
    await all.client.start()
    const other = all.tab()
    await other.client.start()
    all.session.clear = async () => {
      throw new Error('the tab closed')
    }
    await expect(all.client.signOut({ discardPending: false })).rejects.toThrow('the tab closed')
    await all.client.stop()
    return { ...all, other }
  }
  const write = (client: DataClient) =>
    writeChanges(openDb(client), (tx) =>
      tx.execute("insert into departments (id, org_id, name) values ('a', 'o', 'n')"),
    )

  it('is finished by another open tab when the first one closed halfway', async () => {
    const { other, disk } = await interruptedSignOut()
    await other.client.check()
    expect(other.client.state.get()).toEqual({ phase: 'signed_out' })
    expect(other.session.account).toBeNull()
    expect(await disk.list()).toEqual([])
  })

  it('halfway does not undo a later sign-in or stop its changes', async () => {
    const { other, tab } = await interruptedSignOut()
    await other.session.adopt(grant('ann')) // before the other tab noticed
    await vi.waitFor(() => expect(other.session.account?.generation).toBe(1))
    await vi.waitFor(() => expect(other.client.state.get().phase).toBe('open'))
    await write(other.client)
    expect(await queued(openDb(other.client))).toEqual(['a'])
    await other.client.stop()

    const again = tab()
    await again.client.start()
    expect(again.session.account?.userId).toBe('ann')
    expect(await queued(openDb(again.client))).toEqual(['a'])
  })

  it('halfway does not undo a sign-in that comes while another tab finishes it', async () => {
    const { other } = await interruptedSignOut()
    const clear = other.session.clear.bind(other.session)
    other.session.clear = async (...args) => {
      await other.session.adopt(grant('ann'))
      return clear(...args)
    }
    await other.client.check()
    await vi.waitFor(() => expect(other.client.state.get().phase).toBe('open'))
    expect(other.session.account?.userId).toBe('ann')
    await write(other.client)
  })

  it('does not leave the sync state of the last person', async () => {
    const { client, session } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    await session.requireSignIn('ann', await session.accessToken('ann'))
    await vi.waitFor(() => expect(client.syncState.get().kind).toBe('attention'))
    await client.signOut({ discardPending: true })
    expect(client.syncState.get()).toEqual({ kind: 'syncing' })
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
  function breakFirst(open: (file?: string) => CommonPowerSyncDatabase, message: string, times = 1) {
    let broken = 0
    return (file?: string) => {
      const db = open(file)
      if (broken === times) return db
      broken += 1
      const init = db.init.bind(db)
      db.init = async () => {
        await init()
        throw new Error(message)
      }
      return db
    }
  }

  /** An account whose file has bad pages where these tables are. */
  async function damaged(...tables: string[]) {
    const all = await setup()
    await all.session.adopt(grant('ann'))
    await all.client.start()
    await addDepartment(openDb(all.client), 'a')
    await nextUpload(openDb(all.client))
    const pages = await Promise.all(tables.map((table) => rootPage(openDb(all.client), table)))
    await all.client.stop()
    await all.disk.damage(dbFilename('ann', 0), pages)
    return { ...all, ...all.tab() }
  }

  it('is replaced, with the queue and its transaction ids kept', async () => {
    const { client, session, disk, removed, tab } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    const sent = (await nextUpload(openDb(client)))!.body
    const page = await rootPage(openDb(client), 'ps_data__orgs')
    await client.stop()

    await disk.damage(dbFilename('ann', 0), [page])
    disk.open = breakFirst(disk.open, 'database disk image is malformed') as typeof disk.open
    const again = tab()
    await again.client.start()
    expect(again.client.state.get()).toMatchObject({ recovery: { queueLost: false } })
    expect((await nextUpload(openDb(again.client)))!.body).toEqual(sent)
    expect(again.session.account?.generation).toBe(1)
    expect(removed).toContain(dbFilename('ann', 0))
  })

  const report = (db: CommonPowerSyncDatabase, message: string) => {
    const sdk = db as unknown as {
      iterateListeners(fn: (listener: { statusChanged?: (status: unknown) => void }) => void): void
    }
    const downloadError = new Error(message)
    sdk.iterateListeners((listener) => listener.statusChanged?.({ downloadError }))
  }

  it('is replaced while the app runs when syncing finds the damage', async () => {
    const { client } = await damaged('ps_data__orgs')
    await client.start()
    const db = openDb(client)
    report(db, 'database disk image is malformed')
    await vi.waitFor(() =>
      expect(client.state.get()).toMatchObject({ phase: 'open', recovery: { queueLost: false } }),
    )
    expect(openDb(client)).not.toBe(db)
    expect(await queued(openDb(client))).toEqual(['a'])
  })

  it.each([
    'malformed JSON',
    'not a database', // what the SDK's SQLite says about a closed connection
    'The server answered: database disk image is malformed',
  ])('is not assumed when a healthy one reports "%s"', async (message) => {
    const { client, session, removed } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    const db = openDb(client)
    report(db, message)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(openDb(client)).toBe(db)
    expect(session.account?.generation).toBe(0)
    expect(removed).toEqual([])
  })

  it('warns about a lost queue until that is acknowledged, also after a restart', async () => {
    const { client, session, disk, removed, tab } = await setup()
    await session.adopt(grant('ann'))
    await writeFile(disk.path(dbFilename('ann', 0)), 'not SQLite at all '.repeat(1000))
    await client.start()
    expect(client.state.get()).toMatchObject({ phase: 'open', recovery: { queueLost: 'all' } })
    await client.stop()

    const again = tab()
    await again.client.start()
    expect(again.client.state.get()).toMatchObject({ recovery: { queueLost: 'all' } })
    expect(await again.client.signOut({ discardPending: false })).toEqual({
      done: false,
      pending: 0,
      queueLost: 'all',
    })
    expect(removed).not.toContain(dbFilename('ann', 0))
    await again.session.adopt(grant('ann')) // signing in again is no answer
    expect(again.session.account?.queueLost).toBe('all')

    await again.client.dismissRecovery()
    expect(again.client.state.get()).toMatchObject({ phase: 'open', recovery: null })
    expect(await again.client.signOut({ discardPending: false })).toEqual({ done: true, pending: 0 })
    expect(removed).toContain(dbFilename('ann', 0))
    expect(await disk.list()).toEqual([])
  })

  it('does not stop a sign-out that discards', async () => {
    const { client, session, disk } = await damaged('ps_crud', 'ps_data_local__unsent_changes')
    // Opens, because nothing read the bad pages yet.
    disk.open = ((open) => (file?: string) => {
      const db = open(file)
      const getAll = db.getAll.bind(db)
      db.getAll = (sql: string, ...rest) =>
        sql.includes('ps_crud limit 1') ? (Promise.resolve([]) as never) : getAll(sql, ...rest)
      return db
    })(disk.open) as typeof disk.open
    await client.start()
    expect(session.account?.generation).toBe(0)
    expect(await client.signOut({ discardPending: true })).toEqual({ done: true, pending: null })
    expect(session.account).toBeNull()
    expect(await disk.list()).toEqual([])
  })

  it('is replaced when a sign-out that may not discard finds the damage', async () => {
    const { client, session } = await damaged('ps_data_local__unsent_changes')
    await client.start()
    expect(await client.signOut({ discardPending: false })).toEqual({ done: false, pending: null })
    expect(session.account).toMatchObject({ generation: 1, queueLost: 'partly' })
    expect(await queued(openDb(client))).toEqual(['a'])
  })

  it('is recovered from the start when the last attempt stopped halfway', async () => {
    const { client, session, disk } = await damaged('ps_data__orgs')
    disk.open = breakFirst(disk.open, 'database disk image is malformed') as typeof disk.open
    // Left by that attempt, and still in use.
    const left = disk.open(dbFilename('ann', 1))
    await left.init().catch(() => {})
    await addDepartment(left, 'a')
    disk.open = breakFirst(disk.open, 'database disk image is malformed') as typeof disk.open
    const remove = disk.remove
    disk.remove = async (file) => {
      if (file !== dbFilename('ann', 1)) await remove(file)
    }
    await client.start()
    expect(await queued(openDb(client))).toEqual(['a'])
    expect(session.account?.generation).toBe(2)
  })

  it('is tried again when it did not open for a moment', async () => {
    const { client, session, disk, removed } = await setup()
    await session.adopt(grant('ann'))
    const phases: string[] = []
    client.state.subscribe(() => phases.push(client.state.get().phase))
    disk.open = breakFirst(disk.open, 'disk I/O error', 2) as typeof disk.open
    await client.start()
    expect(client.state.get().phase).toBe('open')
    expect(phases).not.toContain('failed')
    expect(removed).toEqual([])
  })

  it('is given up when each replacement is damaged too, until the person tries again', async () => {
    const { client, session, disk } = await setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    let bad = true
    disk.open = ((open) => (file?: string) => {
      const db = open(file)
      const getAll = db.database.getAll.bind(db.database)
      db.database.getAll = ((sql: string, ...rest: never[]) =>
        bad && sql.includes('quick_check')
          ? Promise.resolve([{ quick_check: 'row 1 missing' }])
          : getAll(sql, ...rest)) as typeof db.database.getAll
      return db
    })(disk.open) as typeof disk.open
    await session.adopt(grant('ann'))
    await client.start()
    await addDepartment(openDb(client), 'a')
    let replaced = 0
    for (; replaced < 10; replaced += 1) {
      const db = openDb(client)
      report(db, 'database disk image is malformed')
      await vi.waitFor(() => {
        const state = client.state.get()
        expect(state.phase === 'failed' || (state.phase === 'open' && state.db !== db)).toBe(true)
      })
      if (client.state.get().phase === 'failed') break
    }
    expect(client.state.get()).toMatchObject({ phase: 'failed', userId: 'ann', error: expect.any(DamagedAgainError) })
    expect(replaced).toBe(3)
    bad = false
    await client.retry()
    expect(await queued(openDb(client))).toEqual(['a'])
    log.mockRestore()
  })

  it('is left alone when it only could not be opened', async () => {
    const { client, session, disk, removed } = await setup()
    await session.adopt(grant('ann'))
    disk.open = breakFirst(disk.open, 'The file is in use', 3) as typeof disk.open
    await client.start()
    expect(client.state.get()).toMatchObject({ phase: 'failed' })
    expect(await client.signOut({ discardPending: false })).toMatchObject({ done: false })
    expect(removed).toEqual([])
    await client.retry()
    expect(client.state.get().phase).toBe('open')
  })
})

describe('the account record', () => {
  it('keeps the files when it is gone, and finds them after signing in', async () => {
    const { client, session, disk, removed, storage, tab } = await setup()
    await session.adopt(grant('ann'))
    session.useGeneration('ann', 2)
    await client.start()
    await addDepartment(openDb(client), 'a')
    await client.stop()
    storage.clear()

    const again = tab()
    await again.client.start()
    expect(again.client.state.get()).toEqual({ phase: 'signed_out' })
    expect(removed).toEqual([])
    expect(await disk.list()).toEqual([dbFilename('ann', 2)])
    await again.session.adopt(grant('ann'))
    await vi.waitFor(() => expect(again.client.state.get().phase).toBe('open'))
    expect(await queued(openDb(again.client))).toEqual(['a'])
  })

  it.each(['{"userId":', '{"userId":7}', 'null'])(
    'is not taken for a sign-out when it cannot be read: %s',
    async (json) => {
      const { client, session, removed, storage, tab } = await setup()
      await session.adopt(grant('ann'))
      await client.start()
      await addDepartment(openDb(client), 'a')
      await client.stop()
      storage.setItem('graphbrain.account', json)

      const again = tab()
      await again.client.start()
      expect(again.client.state.get()).toMatchObject({ phase: 'failed', userId: null })
      expect(await again.client.signOut({ discardPending: false })).toEqual({
        done: false,
        pending: null,
      })
      expect(removed).toEqual([])
      await again.session.adopt(grant('ann'))
      await vi.waitFor(() => expect(again.client.state.get().phase).toBe('open'))
      expect(await queued(openDb(again.client))).toEqual(['a'])
    },
  )

  it('can be given up with all data when it cannot be read', async () => {
    const { client, session, storage, disk } = await setup()
    await session.adopt(grant('ann'))
    await client.start()
    await client.stop()
    storage.setItem('graphbrain.account', '{')
    await client.start()
    expect(await client.signOut({ discardPending: true })).toEqual({ done: true, pending: null })
    expect(client.state.get()).toEqual({ phase: 'signed_out' })
    expect(await disk.list()).toEqual([])
    expect(storage.length).toBe(0)
  })

  it('survives a disconnect that fails', async () => {
    const { client, session } = await setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await session.adopt(grant('ann'))
    await client.start()
    openDb(client).disconnect = async () => {
      throw new Error('disconnect failed')
    }
    await session.requireSignIn('ann', await session.accessToken('ann'))
    await vi.waitFor(() => expect(log).toHaveBeenCalled())
    log.mockRestore()
  })
})
