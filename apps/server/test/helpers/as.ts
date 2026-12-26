import type { TransactionSql } from 'postgres'
import { asOwnerFor, asUser } from '../../src/db'
import { sql } from './db'

type Work<T> = (tx: TransactionSql) => Promise<T>

/** `asOwnerFor` and `asUser` on the test database. */
export const withClaims = <T>(userId: string, fn: Work<T>) => asOwnerFor(sql, userId, fn)
export const as = <T>(userId: string, fn: Work<T>) => asUser(sql, userId, fn)

export const DENIED = 'denied'
export type Run = (tx: TransactionSql) => PromiseLike<{ count: number }>

/** Number of rows the statement touched for that user, or DENIED. Changes are rolled back. */
export async function attempt(userId: string, run: Run): Promise<number | typeof DENIED> {
  let count = 0
  const undo = new Error('undo')
  try {
    await as(userId, async (tx) => {
      count = (await run(tx)).count
      throw undo
    })
  } catch (error) {
    if ((error as { code?: string }).code === '42501') return DENIED
    if (error !== undo) throw error
  }
  return count
}

/** Tables with a `synced` column, which people cannot read. */
const AGED = ['audit_events', 'task_events', 'notifications']

/** What row-level security lets the user read, less the rows that no longer sync. */
export async function readable(userId: string, table: string): Promise<string[]> {
  const rows = await as(userId, (tx) => tx`select id from ${tx(table)}`)
  const ids = rows.map((r) => r.id as string).sort()
  if (!AGED.includes(table)) return ids
  const unsynced = await sql`select id from ${sql(table)} where id in ${sql(ids)} and not synced`
  return ids.filter((id) => !unsynced.some((row) => row.id === id))
}
