import { can, nameSchema, type Action, type RejectionCode, type Role } from '@graphbrain/domain'
import type { TransactionSql } from 'postgres'
import { z } from 'zod'

/** Ends the transaction: nothing in it is applied, and the author is told why. */
export class Rejection extends Error {
  constructor(readonly code: RejectionCode) {
    super(code)
  }
}

export type Op = {
  op: 'PUT' | 'PATCH' | 'DELETE'
  id: string
  data: Record<string, unknown>
}

export type WriteContext = {
  /** Runs as the user: column grants and row-level security apply. */
  tx: TransactionSql
  userId: string
  /** The user's role in each company where they are active. All of these are locked. */
  roles: ReadonlyMap<string, Role>
  /** Whether this row was deleted before, in a company where the user may do `action`. */
  wasDeleted: (table: string, id: string, action: Action) => Promise<boolean>
}

/**
 * Applies one operation or throws. It checks permission with can() and looks
 * rows up as the user, so rows of other companies are `not_found`.
 */
export type Handler = (ctx: WriteContext, op: Op) => Promise<void>

const TIME = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(Z|[+-]\d\d)(?::?(\d\d))?$/

/** A real date and time with an offset, in the years 2000 to 2100 UTC. Otherwise null. */
function parseTime(value: string): Date | null {
  const [, day, clock, zone, minutes] = TIME.exec(value) ?? []
  if (!day || !clock || !zone) return null
  // Date turns 30 February into 2 March.
  const midnight = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(midnight.getTime()) || !midnight.toISOString().startsWith(day)) return null
  const time = new Date(`${day}T${clock}${zone === 'Z' ? zone : `${zone}:${minutes ?? '00'}`}`)
  const year = time.getUTCFullYear()
  return year >= 2000 && year <= 2100 ? time : null
}

// Field types ------------------------------------------------------------------

// Lower case, as Postgres returns them, so that ids can be compared.
export const uuid = z.guid().toLowerCase()
export const nullableUuid = uuid.nullable()
// Lengths, formats and time zones are checked by the database.
export const nullableText = z.string().nullable()
export const text = z.string()
export const name = nameSchema
export const nullableTime = z
  .string()
  .transform((value, ctx) => {
    const time = parseTime(value)
    if (!time) ctx.addIssue({ code: 'custom', message: 'Not a date.' })
    return time ?? z.NEVER
  })
  .nullable()

// Helpers ------------------------------------------------------------------------

/** The operation's fields, without the timestamps, which only the server sets. */
export function readFields<T>(op: Op, schema: z.ZodType<T>): T {
  // zod skips this name instead of reporting it.
  if (Object.hasOwn(op.data, '__proto__')) throw new Rejection('unknown_field')
  const { created_at: _created, updated_at: _updated, ...fields } = op.data
  const { success, data, error } = schema.safeParse(fields)
  if (success) return data
  const unknown = error.issues.some((issue) => issue.code === 'unrecognized_keys')
  throw new Rejection(unknown ? 'unknown_field' : 'invalid')
}

/** A company where the user is not active looks the same as one that does not exist. */
export function authorize(ctx: WriteContext, orgId: string, action: Action) {
  const role = ctx.roles.get(orgId)
  if (!role || !can(role, action)) throw new Rejection('forbidden')
}

/**
 * These columns of the row, if the user can see it. Row-level security hides all others.
 * Never `*`: people may not read every column.
 */
export async function findRow<T extends object>(
  { tx }: WriteContext,
  table: string,
  id: string,
  columns: (keyof T & string)[],
): Promise<T | undefined> {
  const [row] = await tx`select ${tx(columns as string[])} from ${tx(table)} where id = ${id}`
  return row as T | undefined
}

export async function requireRow<T extends object>(
  ctx: WriteContext,
  table: string,
  id: string,
  columns: (keyof T & string)[],
): Promise<T> {
  const row = await findRow<T>(ctx, table, id, columns)
  if (!row) throw new Rejection('not_found')
  return row
}

export async function updateRow(
  { tx }: WriteContext,
  table: string,
  id: string,
  values: Record<string, string | Date | null | undefined>,
) {
  if (Object.keys(values).length === 0) return
  const { count } = await tx`update ${tx(table)} set ${tx(values)} where id = ${id}`
  // A row that a policy protects is skipped without an error.
  if (count === 0) throw new Rejection('not_found')
}

/** Nobody joins an archived department, and no department moves below one. */
export async function requireOpenDepartment(ctx: WriteContext, orgId: string, id: string) {
  const department = await requireRow<{ org_id: string; archived_at: Date | null }>(
    ctx,
    'departments',
    id,
    ['org_id', 'archived_at'],
  )
  if (department.org_id !== orgId) throw new Rejection('not_found')
  if (department.archived_at) throw new Rejection('archived')
}

/** Nobody who has left gets a department or a report, or leads one. They can keep what they have. */
export async function requireActivePerson(ctx: WriteContext, orgId: string, id: string) {
  const person = await requireRow<{ org_id: string; status: string }>(
    ctx,
    'memberships',
    id,
    ['org_id', 'status'],
  )
  if (person.org_id !== orgId) throw new Rejection('not_found')
  if (person.status !== 'active') throw new Rejection('deactivated')
}
