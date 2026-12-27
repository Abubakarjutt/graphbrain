import type { Sql } from 'postgres'

/** How long task history and notifications stay on devices. The database keeps them. */
const SYNCED_MS = 90 * 24 * 60 * 60 * 1000

/** Stops syncing older ones, as ageAudit does for the audit log. */
export async function ageProjects(sql: Sql, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - SYNCED_MS)
  await sql`update task_events set synced = false where synced and at < ${cutoff}`
  await sql`update notifications set synced = false where synced and created_at < ${cutoff}`
}
