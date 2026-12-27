import { describe, expect, it, vi } from 'vitest'
import { addDepartment, device } from '../../test/db'
import { createStore } from './browser'
import { syncStateOf, watchSyncState, type SyncState } from './status'

const quiet = {
  online: true,
  connected: true,
  starting: false,
  busy: false,
  pending: 0,
  refused: 0,
  blocked: false,
}

describe('syncStateOf', () => {
  it.each([
    ['synced', {}, { kind: 'synced' }],
    ['uploading', { pending: 2 }, { kind: 'syncing' }],
    ['downloading', { busy: true }, { kind: 'syncing' }],
    ['connecting for the first time', { connected: false, starting: true }, { kind: 'syncing' }],
    ['not connected', { connected: false, pending: 3 }, { kind: 'offline', pending: 3 }],
    ['no network yet noticed by the stream', { online: false }, { kind: 'offline', pending: 0 }],
    ['refused changes', { refused: 2 }, { kind: 'attention', count: 2 }],
    ['sign-in or update needed', { connected: false, blocked: true, pending: 4 }, { kind: 'attention', count: 1 }],
    ['both', { refused: 2, blocked: true }, { kind: 'attention', count: 3 }],
  ])('%s', (_, change, expected) => {
    expect(syncStateOf({ ...quiet, ...change })).toEqual(expected)
  })
})

describe('watchSyncState', () => {
  it('counts what waits and what was refused, until dismissed', async () => {
    const db = (await device()).open()
    const store = createStore<SyncState>({ kind: 'syncing' })
    const watch = watchSyncState(db, store, { blocked: () => false, online: () => false })
    await vi.waitFor(() => expect(store.get()).toEqual({ kind: 'offline', pending: 0 }))
    await addDepartment(db, 'a')
    await addDepartment(db, 'b')
    await vi.waitFor(() => expect(store.get()).toEqual({ kind: 'offline', pending: 2 }))
    await db.execute("insert into unsent_changes (id, reason) values ('x', 'invalid')")
    await vi.waitFor(() => expect(store.get()).toEqual({ kind: 'attention', count: 1 }))
    await db.execute("update unsent_changes set dismissed_at = 'now' where id = 'x'")
    await vi.waitFor(() => expect(store.get()).toEqual({ kind: 'offline', pending: 2 }))
    // A file, until it is uploaded or refused.
    await db.execute("insert into pending_files (id) values ('f')")
    await vi.waitFor(() => expect(store.get()).toEqual({ kind: 'offline', pending: 3 }))
    await db.execute("update pending_files set error = 'No.'")
    await vi.waitFor(() => expect(store.get()).toEqual({ kind: 'attention', count: 1 }))
    watch.stop()
  })

  it('is offline once an attempt to connect has ended, also without an error', async () => {
    const db = (await device()).open()
    await db.init()
    const store = createStore<SyncState>({ kind: 'syncing' })
    const watch = watchSyncState(db, store, { blocked: () => false, online: () => true })
    // As the SDK reports a WebSocket that a browser could not open: `downloadError` stays undefined.
    const report = async (connecting: boolean) => {
      const status = new Proxy(db.currentStatus, {
        get: (target, key) => (key === 'connecting' ? connecting : Reflect.get(target, key, target)),
      })
      Object.defineProperty(db, 'currentStatus', { configurable: true, get: () => status, set: () => {} })
      const sdk = db as unknown as { iterateListeners(fn: (one: { statusChanged?(status: unknown): void }) => void): void }
      sdk.iterateListeners((listener) => listener.statusChanged?.(status))
      await watch.update()
    }
    await report(true)
    expect(store.get()).toEqual({ kind: 'syncing' })
    await report(false)
    expect(store.get()).toEqual({ kind: 'offline', pending: 0 })
    await report(true)
    expect(store.get()).toEqual({ kind: 'offline', pending: 0 })
    watch.stop()
  })

  it('keeps the same object while nothing changes, so that components do not render again', async () => {
    const db = (await device()).open()
    const store = createStore<SyncState>({ kind: 'syncing' })
    const watch = watchSyncState(db, store, { blocked: () => false, online: () => false })
    await vi.waitFor(() => expect(store.get().kind).toBe('offline'))
    const before = store.get()
    await watch.update()
    expect(store.get()).toBe(before)
    watch.stop()
  })
})
