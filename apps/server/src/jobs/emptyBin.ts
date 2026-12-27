import type { Sql } from 'postgres'
import type { RemoveFiles } from '../storage'
import { deleteRecordedFiles, recordFiles } from './deleteFiles'

const KEPT_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Deletes tasks that have been in the bin for 30 days for good, with everything below them.
 * Then removes their files, and any that could not be removed before.
 */
export async function emptyBin(sql: Sql, removeFiles: RemoveFiles, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - KEPT_MS)
  const orgs = await sql<{ id: string }[]>`
    select distinct org_id as id from tasks where deleted_at < ${cutoff}`
  for (const { id: orgId } of orgs) {
    try {
      await sql.begin(async (tx) => {
        await tx`select lock_org(${orgId})`
        // Asked again under the lock: a manager may just have restored one. Subtasks go with
        // their parent.
        const tasks = await tx<{ id: string }[]>`
          select id from tasks t where org_id = ${orgId} and (
            deleted_at < ${cutoff}
            or exists (select from tasks p where p.id = t.parent_id and p.deleted_at < ${cutoff})
          )`
        const ids = tasks.map((task) => task.id)
        await recordFiles(tx, ids)
        await tx`delete from tasks where id = any (${ids}::uuid[])`
      })
    } catch (error) {
      console.error(`Emptying the bin of company ${orgId} failed.`, error)
    }
  }
  await deleteRecordedFiles(sql, removeFiles)
}
