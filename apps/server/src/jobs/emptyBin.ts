import type { Sql } from 'postgres'
import type { RemoveFiles } from '../storage'

const KEPT_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Deletes tasks that have been in the bin for 30 days for good, with everything below them
 * and their files.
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
        // their parent. A locked task takes no new file.
        const tasks = await tx<{ id: string }[]>`
          select id from tasks t where org_id = ${orgId} and (
            deleted_at < ${cutoff}
            or exists (select from tasks p where p.id = t.parent_id and p.deleted_at < ${cutoff})
          ) for update`
        if (tasks.length === 0) return
        const ids = tasks.map((task) => task.id)
        const files = await tx<{ path: string }[]>`
          select path from attachments where org_id = ${orgId} and task_id = any (${ids}::uuid[])`
        await tx`delete from tasks where org_id = ${orgId} and id = any (${ids}::uuid[])`
        // Before the commit: when it fails the rows stay, and with them the paths for the
        // next run.
        await removeFiles(files.map((file) => file.path))
      })
    } catch (error) {
      console.error(`Emptying the bin of company ${orgId} failed.`, error)
    }
  }
}
