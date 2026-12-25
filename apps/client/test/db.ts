import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { PowerSyncDatabase } from '@powersync/node'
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
  return {
    path: (file: string) => join(directory, file),
    open(file = 'test.db'): CommonPowerSyncDatabase {
      const db = new PowerSyncDatabase({
        schema: appSchema,
        database: { dbFilename: file, dbLocation: directory, readWorkerCount: 1 },
        logger: { log() {} },
      })
      opened.push(db)
      return db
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
