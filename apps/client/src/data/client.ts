import { SyncStreamConnectionMethod, type CommonPowerSyncDatabase } from '@powersync/common'
import { createContext, use, useSyncExternalStore } from 'react'
import { Api } from './api'
import { browserBlobs, type BlobStore } from './blobs'
import { browserLock, createStore, isFirefox, isWebKit, type Lock, type Store } from './browser'
import type { Config } from './config'
import { Connector } from './connector'
import { Photos } from './photos'
import {
  closeDb,
  DamagedAgainError,
  dbFilename,
  generationOf,
  isDamaged,
  listDbs,
  openDb,
  openOrRecover,
  recover,
  removeDb,
  userOf,
  requestPersistentStorage,
  soundsDamaged,
  type OpenedDb,
  type Recovery,
  type StorageStatus,
} from './db'
import { createFiles, storeLock, type Files } from './files'
import { clearForSignOut, countUnsent, signOutMark, type Lost } from './queue'
import { AccountUnreadableError, Session, type Account, type TokenStore } from './session'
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
      /**
       * Set when the database was damaged and replaced: since the app started, or with
       * `queueLost` until `dismissRecovery`, also after a restart.
       */
      recovery: Recovery | null
    }
  /**
   * More than 14 days without contact. The data and the queue are kept, but there is no
   * `db` here, so that nothing can show them before the person signs in again.
   */
  | { phase: 'locked'; userId: string; email: string }
  /**
   * The database did not open. Its files are untouched. `userId` is null when the record
   * of who is signed in cannot be read: signing in with the same account may repair that.
   */
  | { phase: 'failed'; userId: string | null; error: unknown }

export type SignOutResult = {
  done: boolean
  /**
   * Changes and files that only exist on this device: queued, or set aside and not dismissed.
   * When done, they were discarded. Null if they could not be counted.
   */
  pending: number | null
  /** Not done, because the person has not acknowledged yet that changes were lost. */
  queueLost?: Lost
}

export type SignOutOptions = {
  discardPending: boolean
  signIn?: string | null
}

export type DataClientDeps = {
  session: Session
  config: Config
  syncState?: Store<SyncState>
  open?: (userId: string, generation: number) => CommonPowerSyncDatabase
  remove?: (file: string) => Promise<boolean>
  list?: () => Promise<string[]>
  blobs?: (userId: string) => BlobStore
  storageStatus?: (db: CommonPowerSyncDatabase) => Promise<StorageStatus>
  fetch?: typeof fetch
  lock?: Lock
  online?: () => boolean
}

type OpenAccount = Omit<OpenedDb, 'signedOut'> & {
  userId: string
  connector: Connector
  files: Files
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
  /** For what needs a connection. */
  readonly api: Api
  readonly photos: Photos
  #deps: Required<Omit<DataClientDeps, 'fetch'>> & Pick<DataClientDeps, 'fetch'>
  #account: OpenAccount | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #unsubscribe: (() => void) | null = null
  #checking = false
  /** Damaged databases replaced since the app started or the person last tried again. */
  #replaced = 0

  constructor(deps: DataClientDeps) {
    this.#deps = {
      syncState: syncStateStore,
      open: openDb,
      remove: removeDb,
      list: listDbs,
      blobs: browserBlobs,
      storageStatus: requestPersistentStorage,
      lock: browserLock,
      online: () => navigator.onLine !== false,
      ...deps,
    }
    this.session = deps.session
    this.syncState = this.#deps.syncState
    const shared = { session: deps.session, ...(deps.fetch ? { fetch: deps.fetch } : {}) }
    this.api = new Api({ apiUrl: deps.config.apiUrl, ...shared })
    this.photos = new Photos({ ...deps.config, ...shared })
  }

  /** Files of tasks, while `state` is `open`. Another object whenever it has another `db`. */
  get files(): Files | null {
    if (this.state.get().phase === 'locked') return null
    return this.#account?.files ?? null
  }

  /** Needs no network. Resolves when the local data can be read, or nobody is signed in. */
  start(): Promise<void> {
    this.#unsubscribe ??= this.session.subscribe(() => void this.#follow())
    return this.#follow()
  }

  /**
   * Looks for what no event tells: that the 14 days are over, or that another tab closed
   * in the middle of a sign-out. Call it now and then.
   */
  async check(): Promise<void> {
    if (this.#account) await this.#follow()
  }

  /** After `failed`. */
  retry(): Promise<void> {
    this.#replaced = 0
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
    this.#account?.files.networkChanged()
    void this.#account?.watch.update()
  }

  /** The person has seen that changes were lost. */
  dismissRecovery(): Promise<void> {
    return this.#inTurn(async () => {
      this.session.acknowledgeLoss()
      if (this.#account) this.#account.recovery = null
      this.#publish()
    })
  }

  /**
   * Deletes this account's data from the device. It does nothing with changes that are
   * not uploaded, that cannot be counted, or whose loss is not acknowledged yet, unless
   * `discardPending` says that the person chose to lose them.
   * Throws when signed out but with data left on the device; the next start tries again.
   *
   * `signIn` is the `session.signInKey` that the person decided about. When it is no longer
   * the current one, that sign-out is done already, and nothing happens to the new sign-in.
   */
  signOut({ discardPending, signIn }: SignOutOptions): Promise<SignOutResult> {
    return this.#inTurn(async () => {
      const key = this.session.signInKey
      if (signIn !== undefined && signIn !== key) return { done: true, pending: 0 }
      let account: Account | null
      try {
        account = this.session.account
      } catch (error) {
        if (!(error instanceof AccountUnreadableError)) throw error
        if (!discardPending) return { done: false, pending: null }
        // Whose files they are is not known, so all of them go.
        await this.#close()
        await this.#deps.lock('databases', async () => {
          const files = await this.#deps.list()
          const users = files.map(userOf).filter((id) => id !== null)
          await this.#forget(key, [...files, ...users.map(contentsOf)], null)
        })
        return { done: true, pending: null }
      }
      if (!account) return { done: true, pending: 0 }

      const open = this.#account
      const { userId, queueLost } = account
      if (!discardPending) {
        if (!open) return { done: false, pending: null }
        const pending = await countUnsent(open.db).catch(() => null)
        if (queueLost) return { done: false, pending, queueLost }
        if (pending) return { done: false, pending }
      }

      // Not while another tab opens or replaces the file.
      const result = await this.#deps.lock('databases', async () => {
        if (this.session.signInKey !== key) {
          await this.#close() // another tab was faster, and somebody else may be signed in
          return { done: true, pending: 0 }
        }
        let outcome: { cleared: boolean; pending: number | null } = { cleared: false, pending: null }
        if (open) {
          await open.db.disconnect().catch(logError)
          open.connected = false
          // First of all, because other tabs can keep the file from being deleted.
          outcome = await clearForSignOut(open.db, discardPending, account.signIn ?? null).catch(() => outcome)
          if (!outcome.cleared && !discardPending) return { done: false, pending: outcome.pending }
          await open.db.execute('vacuum').catch(() => {})
        }
        await this.#close()
        // Only the open one was cleared.
        await this.#forget(
          key,
          await this.#filesOf(userId, account.generation),
          outcome.cleared && open ? dbFilename(userId, open.generation) : null,
        )
        return { done: true, pending: outcome.pending }
      })
      if (!result.done && open) {
        if (result.pending === null && (await isDamaged(open.db))) await this.#replace(open)
        else this.#connect(open)
      }
      return result
    })
  }

  /**
   * Signs out and deletes the files, unless `key` is not the current sign-in any more.
   * `cleared` is a file that holds no rows any more. Under the `databases` lock.
   */
  async #forget(key: string | null, files: string[], cleared: string | null) {
    const { session } = this
    // Other tabs close their database then.
    if (!(await session.clear(files, () => session.signInKey === key))) return
    this.#showSignedOut()
    const left = await this.#deleteFiles()
    const tokensLeft = await session.clearLeftTokens().then(
      () => false,
      () => true,
    )
    if (tokensLeft || left.some((file) => files.includes(file) && file !== cleared)) {
      throw new Error('You are signed out, but some data on this device could not be deleted.')
    }
  }

  #showSignedOut() {
    this.state.set({ phase: 'signed_out' })
    this.syncState.set({ kind: 'syncing' }) // the last person's is not for the next
    this.photos.clear()
  }

  async #filesOf(userId: string, generation: number | null): Promise<string[]> {
    const listed = await this.#deps.list().catch(() => [])
    const known = Array.from({ length: (generation ?? 0) + 1 }, (_, n) => dbFilename(userId, n))
    const databases = listed.filter((file) => generationOf(userId, file) !== null)
    return [...new Set([...known, ...databases, contentsOf(userId)])]
  }

  /**
   * Deletes the files of accounts that signed out, and no others: a missing account
   * record alone does not mean that anybody chose to delete their changes.
   * Returns what is still there. Under the `databases` lock.
   */
  async #deleteFiles(): Promise<string[]> {
    const { session } = this
    const left: string[] = []
    for (const file of session.filesToDelete) {
      const userId = file.startsWith(CONTENTS) ? file.slice(CONTENTS.length) : null
      const removed = userId
        ? // Another tab may be keeping one at this moment.
          this.#deps.lock(storeLock(userId), () => this.#deps.blobs(userId).clear()).then(() => true)
        : this.#deps.remove(file)
      if (!(await removed.catch(() => false))) left.push(file)
    }
    session.setFilesToDelete(left)
    return left
  }

  /** Makes what is open match the session. */
  #follow(): Promise<void> {
    return this.#inTurn(async () => {
      let account: Account | null
      try {
        account = this.session.account
      } catch (error) {
        await this.#close()
        this.state.set({ phase: 'failed', userId: null, error })
        return
      }
      const open = this.#account
      if (
        open &&
        (open.userId !== account?.userId ||
          open.generation !== account.generation ||
          // Another tab cleared it. Opening again finds out what that means.
          (await signOutMark(open.db).catch(() => null)))
      ) {
        await this.#close()
      }
      if (account) await this.#show(account.userId)
      else {
        this.#showSignedOut()
        await this.session.clearLeftTokens().catch(logError)
      }
      if (this.session.filesToDelete.length > 0) {
        await this.#deps.lock('databases', () => this.#deleteFiles())
      }
    }).catch(logError)
  }

  /** Opens the database if it is not open, and shows it. */
  async #show(userId: string, damaged?: OpenAccount) {
    if (!this.#account) {
      try {
        if (!(await this.#openPatiently(userId, damaged))) return this.#showSignedOut()
      } catch (error) {
        this.state.set({ phase: 'failed', userId, error })
        return
      }
    }
    this.#connect(this.#account!)
    this.#publish()
    await this.#account!.watch.update()
  }

  /** On a busy device the browser can fail to read any file for a moment. */
  async #openPatiently(userId: string, damaged?: OpenAccount): Promise<boolean> {
    for (const delay of RETRY_DELAYS_MS) {
      try {
        return await this.#open(userId, damaged)
      } catch (error) {
        console.warn('The local database did not open, trying again:', error)
        // It may be closed by now, and nothing can be rescued from it then. Start from the file.
        if (damaged) await closeDb(damaged.db)
        damaged = undefined
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
    }
    return this.#open(userId, damaged)
  }

  /** Under the `databases` lock. Null when the person signed out in the meantime. */
  async #openFile(userId: string, damaged?: OpenAccount): Promise<OpenedDb | null> {
    const { session } = this
    const { open } = this.#deps
    const { account } = session
    if (account?.userId !== userId) {
      if (damaged) await closeDb(damaged.db)
      return null
    }
    const remove = async (file: string) =>
      !session.filesToDelete.includes(file) && (await this.#deps.remove(file))
    const chosen = account.generation === null ? await this.#chooseGeneration(userId) : null
    const current = account.generation ?? chosen!.generation
    const mine = damaged?.generation === current
    if (damaged && !mine) await closeDb(damaged.db) // another tab replaced it
    let result =
      damaged && mine
        ? await recover(damaged.db, userId, current, open, remove)
        : await openOrRecover(userId, current, open, remove)

    if (result.signedOut) {
      await closeDb(result.db)
      if ((account.signIn ?? null) === result.signedOut.signIn) {
        // The app closed in the middle of a sign-out, so finish it.
        const files = await this.#filesOf(userId, current)
        const { signIn } = result.signedOut
        const same = () => (session.account?.signIn ?? null) === signIn
        if (!(await session.clear(files, same))) return this.#openFile(userId)
        await this.#deleteFiles()
        return null
      }
      // Left by an earlier sign-in.
      session.setFilesToDelete([...session.filesToDelete, dbFilename(userId, current)])
      let next = current + 1
      while (!(await remove(dbFilename(userId, next)).catch(() => false))) {
        next += 1
        if (next > current + 20) throw new Error('Old database files could not be deleted.')
      }
      result = await openOrRecover(userId, next, open, remove)
    }
    const { generation, recovery } = result
    if (generation !== account.generation) {
      session.useGeneration(userId, generation, recovery?.queueLost || (chosen?.queueLost ?? false))
    }
    // What could not be read may still be saved by hand, so that file stays until sign-out.
    if (recovery && !recovery.queueLost) {
      session.setFilesToDelete([...session.filesToDelete, dbFilename(userId, current)])
      await this.#deleteFiles()
    }
    return result
  }

  /** After a sign-in: the newest file of that person, if there is one that was not signed out. */
  async #chooseGeneration(userId: string): Promise<{ generation: number; queueLost: Lost }> {
    const toDelete = this.session.filesToDelete
    const generations = (files: string[]) =>
      files.map((file) => generationOf(userId, file)).filter((n) => n !== null)
    const kept = generations((await this.#deps.list()).filter((file) => !toDelete.includes(file)))
    const newest = Math.max(-1, ...kept)
    const newestToDelete = Math.max(-1, ...generations(toDelete))
    return {
      generation: newest > newestToDelete ? newest : newestToDelete + 1,
      // An older file is only kept when it holds changes that could not be read.
      queueLost: kept.length > 1 && 'partly',
    }
  }

  /** False when the person signed out in the meantime. */
  async #open(userId: string, damaged?: OpenAccount): Promise<boolean> {
    const { lock, session, storageStatus } = this.#deps
    // One tab at a time, so that two do not replace the same damaged file.
    const opened = await lock('databases', () => this.#openFile(userId, damaged))
    if (!opened) return false

    const connector = new Connector({
      userId,
      apiUrl: this.#deps.config.apiUrl,
      session,
      lock,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    })
    const { db } = opened
    // Left by an earlier sign-out of the same person. From now on `files` removes what no row
    // has, and deleting all of it would take what they add.
    if (session.filesToDelete.includes(contentsOf(userId))) {
      session.setFilesToDelete(session.filesToDelete.filter((file) => file !== contentsOf(userId)))
    }
    const files = createFiles({
      ...{ db, userId, session, lock, blobs: this.#deps.blobs(userId) },
      supabaseUrl: this.#deps.config.supabaseUrl,
      publishableKey: this.#deps.config.publishableKey,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    })
    const watch = watchSyncState(db, this.syncState, {
      blocked: () => session.signInNeeded || connector.updateRequired,
      online: this.#deps.online,
    })
    const stops = [
      watch.stop,
      files.stop,
      connector.subscribe(() => {
        this.#publish()
        void watch.update()
      }),
      db.registerListener({
        statusChanged: ({ connected, downloadError, uploadError }) => {
          if (connected) session.noteContact()
          if (soundsDamaged(downloadError) || soundsDamaged(uploadError)) {
            void this.#checkDamage(db).catch(logError)
          }
        },
      }),
      // A sign-out in another tab. That tab normally finishes it, and #openFile waits for it.
      db.onChange(
        { onChange: () => this.check() },
        { tables: ['device_state'] },
      ),
    ]
    const account: OpenAccount = {
      ...opened,
      userId,
      connector,
      files,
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
    return true
  }

  /** Replaces the database, but only if SQLite confirms that it is damaged. */
  async #checkDamage(db: CommonPowerSyncDatabase) {
    if (this.#checking) return
    this.#checking = true
    try {
      if (!(await isDamaged(db))) return
      await this.#inTurn(async () => {
        if (this.#account?.db === db) await this.#replace(this.#account)
      })
    } finally {
      this.#checking = false
    }
  }

  async #replace(damaged: OpenAccount) {
    if (this.#replaced >= MAX_REPLACEMENTS) {
      // The device itself seems to be the problem. The file stays, with the queue in it.
      await this.#close()
      this.state.set({ phase: 'failed', userId: damaged.userId, error: new DamagedAgainError() })
      return
    }
    this.#replaced += 1
    damaged.stop()
    this.#account = null
    this.state.set({ phase: 'starting' })
    await this.#show(damaged.userId, damaged)
  }

  #connect(open: OpenAccount) {
    if (this.session.signInNeeded) {
      if (!open.connected) return
      open.connected = false
      // Not awaited: this can run inside an upload, which disconnecting waits for.
      void open.db.disconnect().catch(logError)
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
        // Firefox leaves the HTTP stream of a closed page open when a service worker is there,
        // and with six of them nothing else gets through to the sync service.
        connectionMethod: isWebKit() || isFirefox()
          ? SyncStreamConnectionMethod.WEB_SOCKET
          : SyncStreamConnectionMethod.HTTP,
      })
      .catch((error: unknown) => console.error('Sync could not start:', error))
  }

  #publish() {
    const open = this.#account
    if (!open) return
    if (this.session.expired) {
      const { userId } = open
      if (this.state.get().phase === 'locked') return
      this.state.set({ phase: 'locked', userId, email: this.session.account?.email ?? '' })
      return
    }
    const { userId, db, connector, storage } = open
    const lost = this.session.queueLost
    if (lost !== (open.recovery?.queueLost ?? false)) open.recovery = lost ? { queueLost: lost } : null
    const { recovery } = open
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

const logError = (error: unknown) => console.error('The local data client failed:', error)

/** In `session.filesToDelete`, the contents of somebody's files, which no database holds. */
const CONTENTS = 'graphbrain-files-'
const contentsOf = (userId: string) => CONTENTS + userId

const RETRY_DELAYS_MS = [250, 750]
const MAX_REPLACEMENTS = 3
const CHECK_INTERVAL_MS = 60_000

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
  const check = () => void client.check()
  setInterval(check, CHECK_INTERVAL_MS)
  document.addEventListener('visibilitychange', check)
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

/** For tests. The app has the one client that `startDataClient` started. */
export const DataClientContext = createContext<DataClient | null>(null)

export const useDataClient = (): DataClient => use(DataClientContext) ?? started()

export function useDataState(): DataState {
  const { state } = useDataClient()
  return useSyncExternalStore(state.subscribe, state.get)
}

export const signOut = (opts: SignOutOptions): Promise<SignOutResult> =>
  started().signOut(opts)

export const dismissRecovery = (): Promise<void> => started().dismissRecovery()
