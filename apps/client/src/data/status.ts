import type { CommonPowerSyncDatabase } from '@powersync/common'
import { useSyncExternalStore } from 'react'
import { createStore, type Store } from './browser'
import { FILE_KEY, FILE_WAITS, QUEUED_COUNT, REJECTION_KEY, UNSENT_KEY } from './queue'

export type SyncState =
  | { kind: 'synced' }
  | { kind: 'syncing' }
  /** `pending` is how many saved changes and files wait to be uploaded. */
  | { kind: 'offline'; pending: number }
  /**
   * Only the person can solve this. `count` is the number of refused changes not
   * dismissed yet, plus one when they have to sign in or update the app.
   */
  | { kind: 'attention'; count: number }

type Facts = {
  online: boolean
  connected: boolean
  /** The first attempt to connect has neither worked nor failed yet. */
  starting: boolean
  /** Downloading, or the first download has not finished. */
  busy: boolean
  pending: number
  refused: number
  /** Sign-in or an update is needed. */
  blocked: boolean
}

export function syncStateOf(facts: Facts): SyncState {
  const { online, connected, starting, busy, pending, refused, blocked } = facts
  const count = refused + (blocked ? 1 : 0)
  if (count > 0) return { kind: 'attention', count }
  if (!online || (!connected && !starting)) return { kind: 'offline', pending }
  return { kind: starting || busy || pending > 0 ? 'syncing' : 'synced' }
}

const COUNTS = `select
  ${QUEUED_COUNT}
    + (select count(*) from pending_files f where ${FILE_WAITS}) as pending,
  (select count(distinct k) from (
      select ${REJECTION_KEY} as k from write_rejections where dismissed_at is null
      union all select ${UNSENT_KEY} from unsent_changes where dismissed_at is null
      union all select ${FILE_KEY} from pending_files f where error is not null and dismissed_at is null)) as refused`

/** Keeps `store` up to date until stopped. Call `update` when what `ask` answers changes. */
export function watchSyncState(
  db: CommonPowerSyncDatabase,
  store: Store<SyncState>,
  ask: { blocked: () => boolean; online: () => boolean },
) {
  let stopped = false
  let connecting = false
  /** One attempt to connect has ended, well or not. */
  let tried = false
  let latest = 0

  async function update() {
    const turn = (latest += 1)
    const counts = await db
      .get<{ pending: number; refused: number }>(COUNTS)
      .catch(() => null) // closed, or damaged, which the status reports
    if (!counts || stopped || turn !== latest) return
    const { connected, downloading, hasSynced, downloadError } = db.currentStatus
    const next = syncStateOf({
      ...counts,
      connected,
      starting: !connected && !tried && !downloadError,
      busy: downloading || !hasSynced,
      online: ask.online(),
      blocked: ask.blocked(),
    })
    if (JSON.stringify(next) !== JSON.stringify(store.get())) store.set(next)
  }

  const run = () => void update()
  // Not only by `downloadError`: the SDK leaves it undefined when a browser cannot open a WebSocket.
  const follow = (status: { connected: boolean; connecting: boolean }) => {
    tried ||= status.connected || (connecting && !status.connecting)
    connecting = status.connecting
  }
  follow(db.currentStatus)
  const stopStatus = db.registerListener({
    statusChanged: (status) => {
      follow(status)
      run()
    },
  })
  const stopTables = db.onChange(
    { onChange: run },
    { tables: ['ps_crud', 'write_rejections', 'unsent_changes', 'pending_files'] },
  )
  run()
  return {
    update,
    stop() {
      stopped = true
      stopStatus()
      stopTables()
    },
  }
}

export const syncStateStore = createStore<SyncState>({ kind: 'syncing' })

export function useSyncState(): SyncState {
  return useSyncExternalStore(syncStateStore.subscribe, syncStateStore.get)
}
