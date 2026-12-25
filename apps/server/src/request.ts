import type { Role } from '@graphbrain/domain'
import type { Context } from 'hono'
import type { Sql, TransactionSql } from 'postgres'
import { z } from 'zod'
import { asOwnerFor } from './db'
import { ApiError, forbidden } from './errors'

export const roleSchema = z.enum(['admin', 'hr', 'finance', 'member', 'guest'], {
  error: 'Choose a role.',
}) satisfies z.ZodType<Role>

export const isUuid = (value: string) => z.guid().safeParse(value).success

export async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const json: unknown = await c.req.json().catch(() => {
    throw new ApiError(400, 'invalid', 'The request is not valid JSON.')
  })
  const { data, error } = schema.safeParse(json)
  if (error) throw new ApiError(400, 'invalid', error.issues[0]?.message ?? 'Not valid.')
  return data as T
}

/**
 * Runs `fn` as the table owner for an active member of the company, and refuses
 * everyone else. `fn` still has to check with can() what this member may do.
 *
 * The company lock comes first, so two of these never overlap in one company and
 * `actor` cannot lose their role halfway. Unknown companies look like forbidden ones.
 */
export async function asMember<T>(
  sql: Sql,
  orgId: string,
  userId: string,
  fn: (tx: TransactionSql, actor: { id: string; role: Role }) => Promise<T>,
): Promise<T> {
  if (!isUuid(orgId)) throw forbidden()
  return asOwnerFor(sql, userId, async (tx) => {
    await tx`select lock_org(${orgId})`
    const [actor] = await tx<{ id: string; role: Role }[]>`select id, role from memberships
      where org_id = ${orgId} and user_id = ${userId} and status = 'active'`
    if (!actor) throw forbidden()
    return fn(tx, actor)
  })
}
