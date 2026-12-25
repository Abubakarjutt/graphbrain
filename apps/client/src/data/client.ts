import { SyncStreamConnectionMethod, type CommonPowerSyncDatabase } from '@powersync/common'
import { useSyncExternalStore } from 'react'
import { browserLock, createStore, isWebKit, type Lock, type Store } from './browser'
import type { Config } from './config'
import { Connector } from './connector'
import {
  closeDb,
  dbFilename,
  isDamaged,
  openDb,
  openOrRecover,
  recover,
  removeAllDbs,
  removeDb,
  requestPersistentStorage,
  type OpenedDb,
  type Recovery,
  type StorageStatus,
} from './db'
import { pendingChanges } from './queue'
import { Session, type TokenStore } from './session'
import { syncStateStore, watchSyncState, type SyncState } from './status'

export type DataState =
  | { phase: 'starting' }
  | { phase: 'signed_out' }
  | {
      phase: 'open'
      userId: string
      db: CommonPowerSyncDatabase
      /** The data can be read and changed, but nothing syncs until they sign in. */
      signInNeeded: boolean
      updateRequired: boolean
      /** Null until the browser, or the person it asks, has answered. */
      storage: StorageStatus | null
      /** Set when the database was damaged and replaced since the app started. */
      recovery: Recovery | null
    }
  /** The database did not open. Its files are untouched. */
  | { phase: 'failed'; userId: string; error: unknown }

export type SignOutResult = {
  done: boolean
  /**
   * Changes that only exist on this device: queued, or set aside and not dismissed.
   * When done, they were discarded. 0 while not done means that they could not be counted.
   */
  pending: number
}

export type DataClientDeps = {
  session: Session
  config: Config
  syncState?: Store<SyncState>
  open?: (userId: string, generation: number) => CommonPowerSyncDatabase
  remove?: (file: string) => Promise<boolean>
  removeAll?: () => Promise<void>
  storageStatus?: (db: CommonPowerSyncDatabase) => Promise<StorageStatus>
  fetch?: typeof fetch
  lock?: Lock
  online?: () => boolean
}

type OpenAccount = OpenedDb & {
  userId: string
  connector: Connector
  connected: boolean
  storage: StorageStatus | null
  watch: ReturnType<typeof watchSyncState>
  stop: () => void
}

/**
 * Opens the database of whoever is signed in, keeps it syncing, and closes and
 * deletes it at sign-out. It follows the session, also when another tab changes it.
 */
export class DataClient {
  readonly state = createStore<DataState>({ phase: 'starting' })
  readonly syncState: Store<SyncState>
  readonly session: Session
  #deps: Required<Omit<DataClientDeps, 'fetch'>> & Pick<DataClientDeps, 'fetch'>
  #account: OpenAccount | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #unsubscribe: (() => void) | null = null

  constructor(deps: DataClientDeps) {
    this.#deps = {
      syncState: syncStateStore,
      open: openDb,
      remove: removeDb,
      removeAll: removeAllDbs,
      storageStatus: requestPersistentStorage,
      lock: browserLock,
      online: () => navigator.onLine !== false,
      ...deps,
    }
    this.session = deps.session
    this.syncState = this.#deps.syncState
  }

  /** Needs no network. Resolves when the local data can be read, or nobody is signed in. */
  start(): Promise<void> {
    this.#unsubscribe ??= this.session.subscribe(() => void this.#follow())
    return this.#follow()
  }

  /** After `failed`. */
  retry(): Promise<void> {
    return this.#follow()
  }

  /** Closes everything and keeps the data. */
  async stop() {
    this.#unsubscribe?.()
    this.#unsubscribe = null
    await this.#inTurn(() => this.#close())
  }

  /** Call when the network comes or goes. */
  networkChanged() {
    this.#account?.connector.retrySoon()
    void this.#account?.watch.update()
  }

  /**
   * Deletes this account's data from the device. With changes that are not uploaded
   * it does nothing, unless `discardPending` says that the person chose to lose them.
   * Throws when signed out but with data left on the device; the next start tries again.
   */
  signOut({ discardPending }: { discardPending: boolean }): Promise<SignOutResult> {
    return this.#inTurn(async () => {
      const { account } = this.session
      if (!account) return { done: true, pending: 0 }
      const open = this.#account
      if (!open && !discardPending) return { done: false, pending: 0 }

      let pending = 0
      let cleared = false
      if (open) {
        pending = await countUnsent(open.db)
        if (pending > 0 && !discardPending) return { done: false, pending }
        await open.db.disconnect()
        pending = await countUnsent(open.db) // another tab may have saved something
        if (pending > 0 && !discardPending) {
          open.connected = false
          this.#connect(open)
          return { done: false, pending }
        }
        // First of all, because other tabs can keep the file from being deleted.
        cleared = await open.db.disconnectAndClear().then(
          () => true,
          () => false, // damaged: deleting the file has to do
        )
        await open.db.execute('vacuum').catch(() => {})
      }
      await this.#close()
      await this.session.clear() // other tabs close their database
      this.state.set({ phase: 'signed_out' })
      for (let generation = 0; generation <= account.generation; generation += 1) {
        const file = dbFilename(account.userId, generation)
        const deleted = await this.#deps.remove(file).catch(() => false)
        // Only the last one was cleared.
        if (!deleted && !(cleared && generation === account.generation)) {
          throw new Error('You are signed out, but some data on this device could not be deleted.')
        }
      }
      return { done: true, pending }
    })
  }

  /** Makes what is open match the session. */
  #follow(): Promise<void> {
    return this.#inTurn(async () => {
      const { account } = this.session
      const open = this.#account
      if (open && (open.userId !== account?.userId || open.generation !== account.generation)) {
        await this.#close()
      }
      if (!account) {
        this.state.set({ phase: 'signed_out' })
        await this.#deps.removeAll().catch(() => {})
        return
      }
      if (!this.#account) {
        try {
          await this.#open(account.userId)
        } catch (error) {
          this.state.set({ phase: 'failed', userId: account.userId, error })
          return
        }
      }
      this.#connect(this.#account!)
      this.#publish()
      await this.#account!.watch.update()
    })
  }

  async #open(userId: string, damaged?: OpenAccount) {
    const { open, remove, lock, session, storageStatus } = this.#deps
    // One tab at a time, so that two do not replace the same damaged file.
    const opened = await lock(`open-${userId}`, async () => {
      const current = session.account?.generation ?? 0
      const mine = damaged?.generation === current
      if (damaged && !mine) await closeDb(damaged.db) // another tab replaced it
      const result =
        damaged && mine
          ? await recover(damaged.db, userId, current, open, remove)
          : await openOrRecover(userId, current, open, remove)
      if (result.recovery) {
        session.useGeneration(userId, result.generation)
        // An unreadable queue may still be saved by hand, so that file stays until sign-out.
        if (!result.recovery.queueLost) await remove(dbFilename(userId, current))
      }
      return result
    })

    const connector = new Connector({
      userId,
      apiUrl: this.#deps.config.apiUrl,
      session,
      lock,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    })
    const { db } = opened
    const watch = watchSyncState(db, this.syncState, {
      blocked: () => session.signInNeeded || connector.updateRequired,
      online: this.#deps.online,
    })
    const stops = [
      watch.stop,
      connector.subscribe(() => {
        this.#publish()
        void watch.update()
      }),
      db.registerListener({
        statusChanged: ({ connected, downloadError, uploadError }) => {
          if (connected) session.noteContact()
          if (isDamaged(downloadError) || isDamaged(uploadError)) void this.#replaceDamaged(db)
        },
      }),
    ]
    const account: OpenAccount = {
      ...opened,
      userId,
      connector,
      connected: false,
      watch,
      storage: null,
      stop: () => stops.forEach((stop) => stop()),
    }
    this.#account = account
    void storageStatus(db)
      .catch(() => 'may_be_cleared' as const)
      .then((storage) => {
        account.storage = storage
        this.#publish()
      })
  }

  #replaceDamaged(db: CommonPowerSyncDatabase): Promise<void> {
    return this.#inTurn(async () => {
      const damaged = this.#account
      if (damaged?.db !== db) return // already replaced
      damaged.stop()
      this.#account = null
      this.state.set({ phase: 'starting' })
      try {
        await this.#open(damaged.userId, damaged)
      } catch (error) {
        this.state.set({ phase: 'failed', userId: damaged.userId, error })
        return
      }
      this.#connect(this.#account!)
      this.#publish()
    })
  }

  #connect(open: OpenAccount) {
    if (this.session.signInNeeded) {
      if (!open.connected) return
      open.connected = false
      // Not awaited: this can run inside an upload, which disconnecting waits for.
      void open.db.disconnect()
      return
    }
    if (open.connected) return
    open.connected = true
    // Not awaited: offline this only resolves when the first attempt has failed.
    open.db
      .connect({
        powerSyncEndpoint: this.#deps.config.powerSyncUrl,
        authenticator: open.connector,
        upload: open.connector.upload,
        // WebKit holds back a small HTTP response until more follows, here up to 20 seconds.
        connectionMethod: isWebKit()
          ? SyncStreamConnectionMethod.WEB_SOCKET
          : SyncStreamConnectionMethod.HTTP,
      })
      .catch((error: unknown) => console.error('Sync could not start:', error))
  }

  #publish() {
    const open = this.#account
    if (!open) return
    const { userId, db, connector, storage, recovery } = open
    const next: DataState = {
      phase: 'open',
      userId,
      db,
      signInNeeded: this.session.signInNeeded,
      updateRequired: connector.updateRequired,
      storage,
      recovery,
    }
    const now = this.state.get()
    const keys = Object.keys(next) as (keyof DataState)[]
    if (keys.some((key) => next[key] !== now[key])) this.state.set(next)
  }

  async #close() {
    const open = this.#account
    if (!open) return
    this.#account = null
    open.stop()
    await closeDb(open.db)
  }

  #inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(fn)
    this.#queue = result.catch(() => {})
    return result
  }
}

async function countUnsent(db: CommonPowerSyncDatabase): Promise<number> {
  const { n } = await db.get<{ n: number }>(
    'select count(*) as n from unsent_changes where dismissed_at is null',
  )
  return n + (await pendingChanges(db))
}

let current: DataClient | null = null

/** Starts the app's one client. The desktop app passes its own token store. */
export function startDataClient(config: Config, tokens?: TokenStore): DataClient {
  if (current) return current
  const client = new DataClient({
    config,
    session: new Session({
      authUrl: config.supabaseUrl,
      publishableKey: config.publishableKey,
      ...(tokens ? { tokens } : {}),
    }),
  })
  current = client
  client.session.followOtherTabs()
  for (const event of ['online', 'offline']) {
    window.addEventListener(event, () => client.networkChanged())
  }
  void client.start()
  return client
}

function started(): DataClient {
  if (!current) throw new Error('Call startDataClient first.')
  return current
}

export function useDataState(): DataState {
  const { state } = started()
  return useSyncExternalStore(state.subscribe, state.get)
}

export const signOut = (opts: { discardPending: boolean }): Promise<SignOutResult> =>
  started().signOut(opts)
