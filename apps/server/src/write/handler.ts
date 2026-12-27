import {
  can,
  canManageProject,
  canSeeProject,
  nameSchema,
  taskRights,
  type Action,
  type Actor,
  type ProjectRole,
  type RejectionCode,
  type Role,
  type TaskFacts,
  type TaskRights,
} from '@graphbrain/domain'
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
  /** Runs `fn` as the table owner, who sees every row: only for what the user may not read. */
  asOwner: <T>(fn: () => Promise<T>) => Promise<T>
  /**
   * Runs `check` after the last operation, and still undoes everything if it throws. For
   * rules that may be broken on the way. Once per key, however often it is asked for.
   */
  defer: (key: string, check: () => Promise<void>) => void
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
/** SQLite on the devices has no booleans and sends 0 or 1. */
export const flag = z.union([z.boolean(), z.literal([0, 1]).transform((value) => value === 1)])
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
  values: Record<string, string | boolean | Date | null | undefined>,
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

// Projects -----------------------------------------------------------------------

export type ProjectAccess = { orgId: string; actor: Actor; archived: boolean }

/**
 * The user as somebody in this project. It must exist for them, and not be archived unless
 * `archivedOk`. What they may do in it is for the rules of packages/domain to say.
 */
export async function projectAccess(
  ctx: WriteContext,
  projectId: string,
  { archivedOk = false }: { archivedOk?: boolean } = {},
): Promise<ProjectAccess> {
  const project = await requireRow<{
    org_id: string
    archived_at: Date | null
    created_by_membership_id: string
  }>(ctx, 'projects', projectId, ['org_id', 'archived_at', 'created_by_membership_id'])
  const orgId = project.org_id
  const person = await myMembership(ctx, orgId)
  if (!person) throw new Rejection('not_found')

  const members = await ctx.tx<{ membership_id: string; role: ProjectRole }[]>`
    select membership_id, role from project_members where project_id = ${projectId}`
  // Until it has people, a new project is managed by whoever created it.
  const starting = members.length === 0 && project.created_by_membership_id === person.membershipId
  const own = members.find((member) => member.membership_id === person.membershipId)
  const actor: Actor = { ...person, projectRole: starting ? 'manager' : (own?.role ?? null) }
  if (!canSeeProject(actor)) throw new Rejection('not_found')

  const archived = project.archived_at !== null
  if (archived && !archivedOk) throw new Rejection('project_archived')
  return { orgId, actor, archived }
}

/** As projectAccess, for what only managers and admins do. */
export async function manageProject(
  ctx: WriteContext,
  projectId: string,
  opts?: { archivedOk?: boolean },
): Promise<ProjectAccess> {
  const access = await projectAccess(ctx, projectId, opts)
  if (!canManageProject(access.actor)) throw new Rejection('forbidden')
  return access
}

/** The user in this company, if they are active there. */
export async function myMembership(
  { tx, userId, roles }: WriteContext,
  orgId: string,
): Promise<Omit<Actor, 'projectRole'> | undefined> {
  // Only companies that are locked: nothing about the person changes meanwhile.
  if (!roles.has(orgId)) return undefined
  const [row] = await tx<{ id: string; role: Role; can_manage_projects: boolean }[]>`
    select id, role, can_manage_projects from memberships
    where org_id = ${orgId} and user_id = ${userId} and status = 'active'`
  return row && { membershipId: row.id, orgRole: row.role, canManageProjects: row.can_manage_projects }
}

/** At the end somebody on the project can manage it: active, no guest, with the permission. */
export function keepManager(ctx: WriteContext, projectId: string) {
  ctx.defer(`last_manager ${projectId}`, () =>
    // Whoever made the change may no longer see the project.
    ctx.asOwner(async () => {
      const [row] = await ctx.tx<{ found: boolean }[]>`
        select private.project_managers(${projectId}) <> '{}' as found`
      if (!row!.found) throw new Rejection('last_manager')
    }),
  )
}

/** At the end there is a status for work not started and one for finished work. */
export function keepStatuses(ctx: WriteContext, projectId: string) {
  ctx.defer(`last_status ${projectId}`, () =>
    ctx.asOwner(async () => {
      const kinds = await ctx.tx`select distinct category from project_statuses
        where project_id = ${projectId} and category in ('not_started', 'finished')`
      if (kinds.length < 2) throw new Rejection('last_status')
    }),
  )
}

/** The active people on the project: who can be mentioned. */
export async function activeOnProject({ tx }: WriteContext, projectId: string): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`select m.id
    from project_members pm join memberships m on m.id = pm.membership_id
    where pm.project_id = ${projectId} and m.status = 'active'`
  return rows.map((row) => row.id)
}

// Tasks --------------------------------------------------------------------------

export type TaskRow = {
  org_id: string
  project_id: string
  parent_id: string | null
  title: string
  status_id: string
  priority: string
  /** Such as 2027-01-31. */
  due_date: string | null
  assignee_membership_id: string | null
  position: string
  created_by_membership_id: string
  deleted_at: Date | null
  /** Of the parent. */
  parent_assignee: string | null
  parent_deleted: boolean
}

/** The task, also in the bin, if the user can see it. */
export async function findTask({ tx }: WriteContext, id: string): Promise<TaskRow | undefined> {
  const [row] = await tx<TaskRow[]>`
    select t.org_id, t.project_id, t.parent_id, t.title, t.status_id, t.priority,
      t.due_date::text as due_date, t.assignee_membership_id, t.position,
      t.created_by_membership_id, t.deleted_at,
      p.assignee_membership_id as parent_assignee, p.deleted_at is not null as parent_deleted
    from tasks t left join tasks p on p.id = t.parent_id
    where t.id = ${id}`
  return row
}

export type TaskAccess = {
  task: TaskRow
  actor: Actor
  facts: Omit<TaskFacts, 'touched'>
  /** Without `delete`, which also depends on what others added to the task. */
  rights: Omit<TaskRights, 'delete'>
}

/** The task, also in the bin, and what the user may do with it. Its project is not archived. */
export async function taskAccess(ctx: WriteContext, id: string): Promise<TaskAccess> {
  const task = await findTask(ctx, id)
  if (!task) throw new Rejection('not_found')
  const { actor } = await projectAccess(ctx, task.project_id)
  const facts = {
    assigneeId: task.assignee_membership_id,
    createdById: task.created_by_membership_id,
    parentAssigneeId: task.parent_assignee,
    isSubtask: task.parent_id !== null,
  }
  return { task, actor, facts, rights: taskRights(actor, { ...facts, touched: true }) }
}

/** The same for what is added to a task: nothing is, once it is in the bin. */
export async function liveTask(ctx: WriteContext, id: string): Promise<TaskAccess> {
  const access = await taskAccess(ctx, id)
  if (access.task.deleted_at) throw new Rejection('not_found')
  return access
}
