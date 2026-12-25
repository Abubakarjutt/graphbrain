import type { CommonPowerSyncDatabase } from '@powersync/common'
import { PowerSyncDatabase, WASQLiteVFS, type WebDBAdapter } from '@powersync/web'
import { isWebKit } from './browser'
import { rescueQueue, restoreQueue } from './queue'
import { appSchema } from './schema'

const PREFIX = 'graphbrain-'

/** Every account has its own files. `generation` goes up when a damaged one is replaced. */
export const dbFilename = (userId: string, generation = 0) =>
  `${PREFIX}${userId}${generation ? `-${generation}` : ''}.db`

/** Open one per file and page: the SDK lets only one of them connect. */
export function openDb(userId: string, generation = 0): PowerSyncDatabase {
  // Why two: docs/superpowers/notes/stage-1-proofs.md. Never change this for existing
  // files, the SDK does not move the data.
  return new PowerSyncDatabase({
    schema: appSchema,
    database: {
      dbFilename: dbFilename(userId, generation),
      vfs: isWebKit() ? WASQLiteVFS.OPFSCoopSyncVFS : 'auto',
    },
  })
}

/**
 * True when SQLite says that the file itself is damaged. Any other failure, such as
 * a file in use, can pass, and replacing the database for it would lose data.
 */
export const isDamaged = (error: unknown) =>
  /malformed|not a database|SQLITE_(CORRUPT|NOTADB)/i.test(String((error as Error)?.message ?? error))

/** `queueLost`: changes that were not uploaded yet could not be read either. */
export type Recovery = { queueLost: boolean }

type Open = (userId: string, generation: number) => CommonPowerSyncDatabase
export type OpenedDb = {
  db: CommonPowerSyncDatabase
  generation: number
  recovery: Recovery | null
}

/** Opens the account's database, or a new one with the same queue if it is damaged. */
export async function openOrRecover(
  userId: string,
  generation: number,
  open: Open,
  remove: (file: string) => Promise<unknown>,
): Promise<OpenedDb> {
  const db = open(userId, generation)
  try {
    await db.init()
    await db.getAll('select id from ps_crud limit 1')
    return { db, generation, recovery: null }
  } catch (error) {
    if (!isDamaged(error)) {
      await closeDb(db)
      throw error
    }
    return recover(db, userId, generation, open, remove)
  }
}

/**
 * The damaged file is left in place. Delete it once the new generation is recorded,
 * so that nothing is lost if the app closes halfway.
 */
export async function recover(
  damaged: CommonPowerSyncDatabase,
  userId: string,
  generation: number,
  open: Open,
  remove: (file: string) => Promise<unknown>,
): Promise<OpenedDb> {
  const rescued = await rescueQueue(damaged)
  await closeDb(damaged)
  const next = generation + 1
  await remove(dbFilename(userId, next)) // from an attempt that did not finish
  const db = open(userId, next)
  await db.init()
  if (rescued) await restoreQueue(db, rescued)
  return { db, generation: next, recovery: { queueLost: !rescued } }
}

/** Also closes a database that failed to start, which close() alone refuses. */
export async function closeDb(db: CommonPowerSyncDatabase) {
  await db
    .close()
    .catch(async () => db.database.close())
    .catch(() => {})
}

/** Deletes the files of one database. False if they are still in use, for example by another tab. */
export async function removeDb(file: string): Promise<boolean> {
  const root = await opfsRoot()
  if (!root) return true
  // One layout per VFS: SimpleOpfsVFS, which `auto` uses, and OPFSCoopSyncVFS.
  const folder = await root.getDirectoryHandle('powersync').catch(() => null)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 300))
    const results = await Promise.all([
      folder ? removeEntry(folder, file) : true,
      ...['', '-journal', '-wal'].map((suffix) => removeEntry(root, file + suffix)),
    ])
    if (results.every(Boolean)) return true
  }
  return false
}

/** Deletes what an interrupted sign-out left behind. */
export async function removeAllDbs() {
  const root = await opfsRoot()
  if (!root) return
  const folder = await root.getDirectoryHandle('powersync').catch(() => null)
  const files = new Set<string>()
  for (const directory of folder ? [root, folder] : [root]) {
    for await (const name of directory.keys()) {
      if (name.startsWith(PREFIX)) files.add(name.replace(/\.db.*$/, '.db'))
    }
  }
  await Promise.all([...files].map(removeDb))
}

const removeEntry = (directory: FileSystemDirectoryHandle, name: string) =>
  directory.removeEntry(name, { recursive: true }).then(
    () => true,
    (error: unknown) => (error as DOMException).name === 'NotFoundError',
  )

/** Null when the browser has none, for example in some private windows. */
const opfsRoot = () => navigator.storage.getDirectory().catch(() => null)

/**
 * - `persistent`: kept until sign-out.
 * - `may_be_cleared`: the browser refused, and can delete the data when space is short.
 * - `memory_only`: gone when the app closes.
 */
export type StorageStatus = 'persistent' | 'may_be_cleared' | 'memory_only'

/**
 * Asks the browser to keep the data and tells what it answered. Firefox asks the
 * person, so this can take as long as they do.
 */
export async function requestPersistentStorage(
  db: CommonPowerSyncDatabase,
): Promise<StorageStatus> {
  // What `auto` chose.
  const { vfs } = (db.database as WebDBAdapter).getConfiguration()
  if (vfs === WASQLiteVFS.InMemoryVfs) return 'memory_only'
  const { storage } = navigator
  const kept = (await storage.persisted?.()) || (await storage.persist?.())
  return kept ? 'persistent' : 'may_be_cleared'
}
