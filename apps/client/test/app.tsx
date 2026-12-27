import type { Role } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach } from 'vitest'
import { App } from '../src/App'
import { createStore } from '../src/data/browser'
import { DataClient, DataClientContext } from '../src/data/client'
import { dbFilename, type StorageStatus } from '../src/data/db'
import { Session } from '../src/data/session'
import { syncStateStore, type SyncState } from '../src/data/status'
import { API_URL, AUTH_URL, fakeBackend, grant, memoryLocks, memoryStorage, memoryTokenStore } from './backend'
import { memoryBlobs } from './blobs'
import { device } from './db'

// jsdom has no modal dialogs, popovers or scrolling. e2e/ tests what browsers do with them.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}
HTMLElement.prototype.showPopover = function () {
  this.style.display = 'block' // jsdom hides popovers
}
Element.prototype.scrollIntoView = function () {}

/** Counts the writes in progress, so that a test can wait for them and not for a clock. */
function countWrites() {
  const running = new Set<Promise<unknown>>()
  return {
    watch<Db extends CommonPowerSyncDatabase>(db: Db): Db {
      const write = db.writeTransaction.bind(db)
      db.writeTransaction = (...args) => {
        const done = write(...args)
        const settled: Promise<unknown> = done.then(
          () => running.delete(settled),
          () => running.delete(settled),
        )
        running.add(settled)
        return done
      }
      return db
    },
    /** A form saves its fields one after the other, so the end of one write can start the next. */
    async done() {
      do {
        await Promise.all(running)
        await new Promise((resolve) => setTimeout(resolve))
      } while (running.size > 0)
    },
  }
}

const clients: DataClient[] = []
beforeEach(() => {
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null })) // so that settings notice
  setOnline(true)
  syncStateStore.set({ kind: 'synced' })
})
afterEach(async () => {
  cleanup()
  await Promise.all(clients.splice(0).map((client) => client.stop()))
})

/** The short message at the bottom. A hidden region repeats it for screen readers a moment later. */
export const toast = (text: string) => screen.findByText(text, { selector: '.ui-toast *' })

export function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

/** The whole app on a real SQLite file. `syncStateStore` is the test's: nothing here syncs. */
export async function setupApp({ storageStatus = 'persistent' }: { storageStatus?: StorageStatus } = {}) {
  const disk = await device()
  const writes = countWrites()
  const backend = fakeBackend('ann')
  backend.uploadsDown = true
  const clock = { now: Date.now() }
  const storage = memoryStorage()
  const tokens = memoryTokenStore()
  const lock = memoryLocks()
  const blobs = memoryBlobs()
  const session = new Session({
    authUrl: AUTH_URL,
    publishableKey: 'key',
    tokens,
    storage,
    lock,
    now: () => clock.now,
    fetch: backend.fetch,
  })
  const client = new DataClient({
    session,
    lock,
    config: { supabaseUrl: AUTH_URL, publishableKey: 'key', apiUrl: API_URL, powerSyncUrl: 'http://127.0.0.1:9' },
    syncState: createStore<SyncState>({ kind: 'syncing' }),
    open: (userId, generation) => writes.watch(disk.open(dbFilename(userId, generation))),
    remove: async (file) => (await disk.remove(file), true),
    list: () => disk.list(),
    blobs: blobs.of,
    storageStatus: async () => storageStatus,
    fetch: backend.fetch,
  })
  clients.push(client)

  const db = () => {
    const state = client.state.get()
    if (state.phase !== 'open') throw new Error(`not open but ${state.phase}`)
    return state.db
  }
  return {
    client,
    blobs,
    session,
    backend,
    clock,
    storage,
    tokens,
    db,
    /** Waits until everything that was being saved is written. */
    saved: () => act(() => writes.done()),
    /** As if sync had brought these rows. */
    async receive(rows: [table: string, row: Record<string, string | number | null>][]) {
      await db().writeTransaction(async (tx) => {
        for (const [table, row] of rows) {
          const columns = Object.keys(row)
          await tx.execute(
            `insert into ${table} (${columns}) values (${columns.map(() => '?')})`,
            Object.values(row),
          )
        }
        await tx.execute('delete from ps_crud')
      })
    },
    /** The end of the first sync, as the SDK reports it. */
    firstSyncDone() {
      const sdk = db() as unknown as {
        iterateListeners(fn: (listener: { statusChanged?: (status: unknown) => void }) => void): void
      }
      const status = new Proxy(db().currentStatus, {
        get: (target, key) => (key === 'hasSynced' ? true : Reflect.get(target, key, target)),
      })
      Object.defineProperty(db(), 'currentStatus', { configurable: true, get: () => status, set: () => {} })
      sdk.iterateListeners((listener) => listener.statusChanged?.(status))
    },
    signIn: async () => {
      await session.adopt(grant('ann'))
      await client.start()
    },
    open(path = '/') {
      const at = { path: '' }
      const Where = () => {
        const { pathname, search } = useLocation()
        at.path = pathname + search
        return null
      }
      render(
        <StrictMode>
          <DataClientContext value={client}>
            <MemoryRouter initialEntries={[path]}>
              <App />
              <Where />
            </MemoryRouter>
          </DataClientContext>
        </StrictMode>,
      )
      return { user: userEvent.setup(), at }
    },
  }
}

export const company = (role: Role = 'admin', id = 'o1', name = 'Halden Works', slug = 'halden-works') =>
  [
    ['orgs', { id, name, slug, timezone: 'UTC', currency: 'USD' }],
    [
      'memberships',
      {
        id: `me-${id}`,
        org_id: id,
        user_id: 'ann',
        role,
        status: 'active',
        full_name: 'Ann Lee',
        email: 'ann@example.com',
        title: 'Head of People',
        timezone: 'America/New_York',
      },
    ],
  ] as [string, Record<string, string | null>][]

export const person = (id: string, full_name: string, title: string | null = null, status = 'active') =>
  [
    'memberships',
    { id, org_id: 'o1', user_id: `u-${id}`, role: 'member', status, full_name, email: `${id}@example.com`, title },
  ] as [string, Record<string, string | null>]
