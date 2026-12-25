import type { Sql, TransactionSql } from 'postgres'

/**
 * Runs `fn` in a transaction where auth.uid() is `userId`, still as the table
 * owner: grants and row-level security do not apply, so `fn` must authorize the
 * user itself. The audit log records them as the actor.
 */
export async function asOwnerFor<T>(
  sql: Sql,
  userId: string,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  const claims = JSON.stringify({ sub: userId, role: 'authenticated' })
  return (await sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${claims}, true)`
    return fn(tx)
  })) as T
}

/** Runs `fn` as that signed-in user: grants and row-level security apply. */
export function asUser<T>(
  sql: Sql,
  userId: string,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  return asOwnerFor(sql, userId, async (tx) => {
    await tx`set local role authenticated`
    return fn(tx)
  })
}
