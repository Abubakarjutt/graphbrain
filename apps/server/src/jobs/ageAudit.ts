import type { Sql } from 'postgres'

const DAY_MS = 24 * 60 * 60 * 1000
/** How long audit events stay on admins' devices. The database keeps them. */
const SYNCED_DAYS = 90

/**
 * Stops syncing older audit events and returns how many. A stream cannot compare
 * with the current time, so this column does it.
 */
export async function ageAudit(sql: Sql, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - SYNCED_DAYS * DAY_MS)
  const { count } = await sql`update audit_events set synced = false where synced and at < ${cutoff}`
  return count
}
