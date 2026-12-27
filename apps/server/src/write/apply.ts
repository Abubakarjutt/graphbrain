import {
  can,
  MAX_TRANSACTION_OPS,
  type RejectionCode,
  type Role,
  type WriteTransaction,
} from '@graphbrain/domain'
import type { Sql, TransactionSql } from 'postgres'
import { z } from 'zod'
import { asOwnerFor } from '../db'
import { unauthorized } from '../errors'
import { Rejection, uuid, type Handler, type WriteContext } from './handler'
import { attachments } from './handlers/attachments'
import { comments } from './handlers/comments'
import { departmentMembers } from './handlers/departmentMembers'
import { departments } from './handlers/departments'
import { memberships } from './handlers/memberships'
import { notifications } from './handlers/notifications'
import { orgs } from './handlers/orgs'
import { profiles } from './handlers/profiles'
import { projectLabels } from './handlers/projectLabels'
import { projectMembers } from './handlers/projectMembers'
import { projects } from './handlers/projects'
import { projectStatuses } from './handlers/projectStatuses'
import { taskLabels } from './handlers/taskLabels'
import { tasks } from './handlers/tasks'
import { taskUpdates } from './handlers/taskUpdates'
import { writeRejections } from './handlers/writeRejections'

export type WriteResult = { applied: true } | { applied: false; code: RejectionCode }

const handlers = new Map<string, Handler>([
  ['profiles', profiles],
  ['orgs', orgs],
  ['memberships', memberships],
  ['departments', departments],
  ['department_members', departmentMembers],
  ['projects', projects],
  ['project_members', projectMembers],
  ['project_statuses', projectStatuses],
  ['project_labels', projectLabels],
  ['tasks', tasks],
  ['task_labels', taskLabels],
  ['task_updates', taskUpdates],
  ['comments', comments],
  ['attachments', attachments],
  ['notifications', notifications],
  ['write_rejections', writeRejections],
])

/** Tables with org_id, for finding the company of a refused change. */
const COMPANY_TABLES = [
  ...['memberships', 'departments', 'department_members'],
  ...['projects', 'project_members', 'project_statuses', 'project_labels'],
  ...['tasks', 'task_labels', 'task_updates', 'comments', 'attachments', 'notifications'],
]

const opSchema = z.object({
  op: z.enum(['PUT', 'PATCH', 'DELETE']),
  table: z.string(),
  id: uuid,
  // Not z.record, which drops a field called __proto__.
  data: z
    .custom<Record<string, unknown>>((v) => typeof v === 'object' && v !== null && !Array.isArray(v))
    .nullish(),
})

// Shown to the author. They say nothing about rows the author may not see.
const messages: Record<RejectionCode, string> = {
  forbidden: 'You are not allowed to make this change.',
  invalid: 'Some of the details are not valid.',
  cycle: 'This would put a department or a manager above itself.',
  too_deep: 'Departments can be at most 6 levels deep.',
  last_admin: 'A company needs at least one active admin.',
  archived: 'This department is archived.',
  has_departments: 'Move or archive the departments inside it first.',
  deactivated: 'This person is deactivated.',
  not_found: 'This no longer exists.',
  unknown_field: 'This version of the app sent something the server does not accept.',
  not_on_project: 'This person is not on the project.',
  project_archived: 'This project is archived.',
  last_manager: 'A project needs at least one manager.',
  last_status: 'A project needs a status for work not started and one for finished work.',
  parent_deleted: 'The task above it is in the bin. Restore that one first.',
  earlier_refused: 'This builds on an earlier change that was not accepted.',
}

const ATTEMPTS = 3

/**
 * Applies everything in `tx` or nothing. A broken rule, a missing permission or
 * bad data is recorded for the author and answered as a rejection. Anything else
 * throws and records nothing, so the client can send the same transaction again.
 */
export async function applyTransaction(
  sql: Sql,
  userId: string,
  tx: WriteTransaction,
): Promise<WriteResult> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await applyOnce(sql, userId, tx)
    } catch (error) {
      const deadlock = (error as { code?: unknown }).code === '40P01'
      if (!deadlock || attempt === ATTEMPTS) throw error
    }
  }
}

function applyOnce(
  sql: Sql,
  userId: string,
  { clientTxId, ops }: WriteTransaction,
): Promise<WriteResult> {
  return asOwnerFor(sql, userId, async (tx) => {
    // First, so that the same transaction sent twice at once waits here.
    if (!(await claim(tx, userId, clientTxId))) return earlierResult(tx, userId, clientTxId)

    const reject = async (code: RejectionCode, orgId: string | null): Promise<WriteResult> => {
      await tx`insert into write_rejections
          (user_id, org_id, client_tx_id, reason_code, message, payload)
        values (${userId}, ${orgId}, ${clientTxId}, ${code}, ${messages[code]},
          ${tx.json(storable({ clientTxId, ops }) as never)})`
      return { applied: false, code }
    }

    // Before the locks, which hold up everybody else in these companies.
    if (ops.length > MAX_TRANSACTION_OPS) {
      return reject('invalid', await companyOf(tx, await activeRoles(tx, userId), ops[0]))
    }

    const roles = await lockCompanies(tx, userId)
    let current = 0
    try {
      await tx.savepoint(async (sp) => {
        await sp`set local role authenticated`
        const asOwner = asOwnerIn(sp)
        const checks = new Map<string, { index: number; check: () => Promise<void> }>()
        const ctx: WriteContext = {
          ...{ tx: sp, userId, roles, asOwner, wasDeleted: wasDeletedIn(sp, roles, asOwner) },
          defer: (key, check) => {
            if (!checks.has(key)) checks.set(key, { index: current, check })
          },
        }
        for (const [index, op] of ops.entries()) {
          current = index
          await applyOp(ctx, op)
        }
        for (const { index, check } of checks.values()) {
          current = index // the operation that asked for it is the one refused
          await check()
        }
      })
    } catch (error) {
      // Back at the savepoint, which also undid the change of role.
      const code = rejectionCode(error)
      if (!code) throw error
      return reject(code, await companyOf(tx, roles, ops[current]))
    }
    return { applied: true }
  })
}

async function applyOp(ctx: WriteContext, raw: unknown) {
  const { data: op } = opSchema.safeParse(raw)
  if (!op) throw new Rejection('invalid')
  const handler = handlers.get(op.table)
  if (!handler) throw new Rejection('unknown_field')
  await handler(ctx, { op: op.op, id: op.id, data: op.data ?? {} })
}

/** False if this user already sent this transaction. Others can use the same id. */
async function claim(tx: TransactionSql, userId: string, clientTxId: string) {
  // The profile is missing when the user was deleted but their token still works.
  const [profile] = await tx`select from profiles where id = ${userId}`
  if (!profile) throw unauthorized()
  const { count } = await tx`insert into applied_transactions (client_tx_id, user_id)
    values (${clientTxId}, ${userId}) on conflict do nothing`
  return count === 1
}

async function earlierResult(
  tx: TransactionSql,
  userId: string,
  clientTxId: string,
): Promise<WriteResult> {
  const [rejection] = await tx<{ reason_code: RejectionCode }[]>`
    select reason_code from write_rejections
    where user_id = ${userId} and client_tx_id = ${clientTxId}`
  return rejection ? { applied: false, code: rejection.reason_code } : { applied: true }
}

/** The user's role in each company where they are active, in a fixed order. */
async function activeRoles(tx: TransactionSql, userId: string): Promise<Map<string, Role>> {
  const rows = await tx<{ org_id: string; role: Role }[]>`select org_id, role from memberships
    where user_id = ${userId} and status = 'active' order by org_id`
  return new Map(rows.map((row) => [row.org_id, row.role]))
}

/**
 * Locks every company where the user is active, always in the same order, and
 * returns their role in each. Roles are read again under the lock: they cannot
 * change until this transaction ends.
 */
async function lockCompanies(tx: TransactionSql, userId: string): Promise<Map<string, Role>> {
  const companies = [...(await activeRoles(tx, userId)).keys()]
  for (const orgId of companies) await tx`select lock_org(${orgId})`
  const roles = await activeRoles(tx, userId)
  // One joined in the meantime is not locked.
  return new Map([...roles].filter(([orgId]) => companies.includes(orgId)))
}

/** If `fn` throws, going back to the savepoint also undoes the change of role. */
function asOwnerIn(tx: TransactionSql): WriteContext['asOwner'] {
  return async (fn) => {
    await tx`reset role`
    const result = await fn()
    await tx`set local role authenticated`
    return result
  }
}

/** Only admins may read the audit log, so this looks as the table owner. */
function wasDeletedIn(
  tx: TransactionSql,
  roles: Map<string, Role>,
  asOwner: WriteContext['asOwner'],
): WriteContext['wasDeleted'] {
  return async (table, id, action) => {
    const companies = [...roles].filter(([, role]) => can(role, action)).map(([orgId]) => orgId)
    const events = await asOwner(
      () => tx`select from audit_events
        where org_id = any (${companies}::uuid[]) and entity = ${table} and entity_id = ${id}
          and action = 'delete' limit 1`,
    )
    return events.length > 0
  }
}

/** The code for an error the author caused, or null for a failure on our side. */
function rejectionCode(error: unknown): RejectionCode | null {
  if (error instanceof Rejection) return error.code
  const { code, message } = error as { code?: unknown; message?: string }
  if (typeof code !== 'string') return null
  if (code === 'P0001') {
    return message && Object.hasOwn(messages, message) ? (message as RejectionCode) : 'invalid'
  }
  if (code === '23503') return 'not_found' // also a row of another company
  if (code === '42501') return 'forbidden'
  // Data that does not fit its type, or breaks a constraint. That includes an id
  // already taken in another company, which must not look special.
  return /^2[23]...$/.test(code) ? 'invalid' : null
}

/** The company a refused operation was for, if the user is active there. */
async function companyOf(tx: TransactionSql, roles: Map<string, Role>, raw: unknown) {
  const { data: op } = opSchema.safeParse(raw)
  if (!op) return null
  const { data: named } = uuid.safeParse(op.table === 'orgs' ? op.id : op.data?.org_id)
  if (named) return roles.has(named) ? named : null
  if (!COMPANY_TABLES.includes(op.table)) return null
  const [row] = await tx<{ org_id: string }[]>`select org_id from ${tx(op.table)}
    where id = ${op.id} and org_id = any (${[...roles.keys()]}::uuid[])`
  return row?.org_id ?? null
}

/**
 * A copy that jsonb can hold: without NUL, halves of surrogate pairs and
 * extreme nesting. A rejection must always be recorded, whatever was sent.
 */
function storable(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(/[\0\p{Surrogate}]/gu, '\ufffd')
  if (typeof value !== 'object' || value === null) return value
  if (depth === 20) return '…'
  if (Array.isArray(value)) return value.map((item) => storable(item, depth + 1))
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [storable(key), storable(item, depth + 1)]),
  )
}
