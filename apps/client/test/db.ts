import { mkdtemp, open as openFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { PowerSyncDatabase } from '@powersync/node'
// @ts-expect-error It has no types, and one use does not need them.
import Database from 'better-sqlite3'
import { afterEach } from 'vitest'
import { closeDb } from '../src/data/db'
import { appSchema } from '../src/data/schema'

const directories: string[] = []
const opened: CommonPowerSyncDatabase[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map(closeDb))
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

/** Stands for one device's storage: a real SQLite file per name, with the app's schema. */
export async function device() {
  const directory = await mkdtemp(join(tmpdir(), 'graphbrain-client-'))
  directories.push(directory)
  const starting = new Set<string>()
  return {
    path: (file: string) => join(directory, file),
    /**
     * For a second tab, wait for `init()` of the first. In browsers the app and the SDK open one
     * at a time (Web Locks). @powersync/node does not: two that create the same file at once both
     * switch it to WAL, and SQLite refuses one of them with "database is locked".
     */
    open(file = 'test.db'): CommonPowerSyncDatabase {
      if (starting.has(file)) throw new Error(`${file} is still being opened. Wait for init() first.`)
      const db = new PowerSyncDatabase({
        schema: appSchema,
        database: { dbFilename: file, dbLocation: directory, readWorkerCount: 1 },
        logger: { log() {} },
      })
      opened.push(db)
      starting.add(file)
      const started = () => void starting.delete(file)
      db.init().then(started, started)
      return db
    },
    list: async () => [...new Set((await readdir(directory)).map((name) => name.replace(/\.db.*$/, '.db')))],
    /** Overwrites pages of a closed database, as a failing disk would. */
    async damage(file: string, pages: number[]) {
      const sqlite = new Database(join(directory, file))
      sqlite.pragma('wal_checkpoint(TRUNCATE)') // the log would hide the damage
      sqlite.close()
      const handle = await openFile(join(directory, file), 'r+')
      for (const page of pages) await handle.write(Buffer.alloc(4096, 65), 0, 4096, (page - 1) * 4096)
      await handle.close()
    },
    async remove(file: string) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        await rm(join(directory, file + suffix), { force: true })
      }
    },
  }
}

export const addDepartment = (db: CommonPowerSyncDatabase, id: string, name = 'Design') =>
  db.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [id, 'org', name])

export const queued = async (db: CommonPowerSyncDatabase) =>
  (await db.getAll<{ id: string }>("select data ->> 'id' as id from ps_crud order by ps_crud.id"))
    .map((row) => row.id)

/** The first page of a table. */
export const rootPage = async (db: CommonPowerSyncDatabase, table: string) =>
  (await db.get<{ rootpage: number }>('select rootpage from sqlite_master where name = ?', [table]))
    .rootpage
