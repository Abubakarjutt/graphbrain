import type { CommonPowerSyncDatabase } from '@powersync/common'
import { PowerSyncDatabase, WASQLiteVFS, type WebDBAdapter } from '@powersync/web'
import { isWebKit } from './browser'
import { rescueQueue, restoreQueue, signOutMark, type Lost, type SignOutMark } from './queue'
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

/** The generation of one of that user's files, or null for any other file. */
export function generationOf(userId: string, file: string): number | null {
  const start = `${PREFIX}${userId}`
  const rest = file.startsWith(start) && /^(?:-(\d+))?\.db$/.exec(file.slice(start.length))
  return rest ? Number(rest[1] ?? 0) : null
}

/** Whose database file it is, of any generation. */
export const userOf = (file: string): string | null =>
  /^graphbrain-(.+?)(?:-\d{1,6})?\.db$/.exec(file)?.[1] ?? null

/**
 * True for what SQLite says when the file itself is damaged. Only a reason to look with
 * `isDamaged`, because the text may come from elsewhere. Not "not a database" alone,
 * which the SDK's SQLite says about a closed connection.
 */
export const soundsDamaged = (error: unknown) =>
  /database disk image is malformed|malformed database schema|file is not a database|SQLITE_(CORRUPT|NOTADB)/.test(
    String((error as Error | undefined)?.message ?? error),
  )

/** Asks SQLite to check the file. Null when it could not, for example because it is in use. */
export async function isDamaged(db: CommonPowerSyncDatabase): Promise<boolean | null> {
  try {
    const [row] = await db.database.getAll<Record<string, unknown>>('pragma quick_check(1)')
    return row ? Object.values(row)[0] !== 'ok' : null
  } catch (error) {
    return soundsDamaged(error) || null
  }
}

/** The replacements of a damaged database were damaged too, so the device itself seems to be the problem. */
export class DamagedAgainError extends Error {
  constructor() {
    super('The local database was damaged again after it had been replaced.')
  }
}

/** `queueLost`: how much of what was not uploaded yet could not be read either. */
export type Recovery = { queueLost: Lost }

type Open = (userId: string, generation: number) => CommonPowerSyncDatabase
export type OpenedDb = {
  db: CommonPowerSyncDatabase
  generation: number
  recovery: Recovery | null
  /** Set when a sign-out cleared it. */
  signedOut: SignOutMark | null
}

/** Opens the account's database, or a new one with the same queue if it is damaged. */
export async function openOrRecover(
  userId: string,
  generation: number,
  open: Open,
  remove: (file: string) => Promise<boolean>,
): Promise<OpenedDb> {
  const db = open(userId, generation)
  try {
    await db.init()
    await db.getAll('select id from ps_crud limit 1')
    return { db, generation, recovery: null, signedOut: await signOutMark(db) }
  } catch (error) {
    // A file that is too damaged to open cannot be checked. This error is SQLite's own.
    if (soundsDamaged(error) && (await isDamaged(db)) !== false) {
      return recover(db, userId, generation, open, remove)
    }
    await closeDb(db)
    throw error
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
  remove: (file: string) => Promise<boolean>,
): Promise<OpenedDb> {
  const rescued = await rescueQueue(damaged)
  await closeDb(damaged)
  // Never into a file that an unfinished attempt left: it may hold the same changes already.
  let next = generation + 1
  while (!(await remove(dbFilename(userId, next)).catch(() => false))) {
    next += 1
    if (next > generation + 20) throw new Error('Old database files could not be deleted.')
  }
  const db = open(userId, next)
  try {
    await db.init()
    await restoreQueue(db, rescued)
  } catch (error) {
    await closeDb(db)
    throw error
  }
  return { db, generation: next, recovery: { queueLost: rescued.lost }, signedOut: null }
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

/** The files of all accounts on this device. */
export async function listDbs(): Promise<string[]> {
  const root = await opfsRoot()
  if (!root) return []
  const folder = await root.getDirectoryHandle('powersync').catch(() => null)
  const files = new Set<string>()
  for (const directory of folder ? [root, folder] : [root]) {
    for await (const name of directory.keys()) {
      if (name.startsWith(PREFIX)) files.add(name.replace(/\.db.*$/, '.db'))
    }
  }
  return [...files]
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
