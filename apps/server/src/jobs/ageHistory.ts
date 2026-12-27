import { agedRow } from '@graphbrain/description'
import type { Sql } from 'postgres'

/** How long text that was deleted from a description can still be found. */
const KEPT_MS = 90 * 24 * 60 * 60 * 1000

/**
 * Removes for good what was deleted from descriptions over 90 days ago, and versions and lost
 * text older than that. The newest of those versions says what was deleted by then.
 */
export async function ageHistory(sql: Sql, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - KEPT_MS)
  const tasks = await sql<{ orgId: string; id: string }[]>`
    select org_id as "orgId", task_id as id from description_versions where at < ${cutoff}
    union
    select org_id, task_id from description_lost_text where at < ${cutoff}`
  for (const { orgId, id } of tasks) {
    try {
      await sql.begin(async (tx) => {
        await tx`select lock_org(${orgId})`
        const [old] = await tx<{ data: string; snapshot: Uint8Array }[]>`
          select h.data, v.snapshot
          from description_history h join description_versions v on v.task_id = h.task_id
          where h.task_id = ${id} and v.at < ${cutoff}
          order by v.at desc limit 1`
        if (old) {
          await tx`update description_history
            set data = ${agedRow(old.data, old.snapshot)}, updated_at = now()
            where task_id = ${id}`
        }
        await tx`delete from description_versions where task_id = ${id} and at < ${cutoff}`
        await tx`delete from description_lost_text where task_id = ${id} and at < ${cutoff}`
      })
    } catch (error) {
      console.error(`Removing old deleted text of task ${id} failed.`, error)
    }
  }
}
