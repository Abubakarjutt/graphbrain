import { canCreateTask, canManageProject, positionSchema, PRIORITIES, taskRights } from '@graphbrain/domain'
import { z } from 'zod'
import {
  findTask,
  nullableTime,
  nullableUuid,
  projectAccess,
  readFields,
  Rejection,
  requireActivePerson,
  taskAccess,
  updateRow,
  uuid,
  type Handler,
  type TaskAccess,
  type TaskRow,
  type WriteContext,
} from '../handler'

const shape = {
  org_id: uuid,
  project_id: uuid,
  parent_id: nullableUuid,
  title: z.string().trim(),
  status_id: uuid,
  priority: z.enum(PRIORITIES),
  due_date: z.iso.date().nullable(),
  assignee_membership_id: nullableUuid,
  position: positionSchema,
  created_by_membership_id: uuid,
}
// A full row. The client leaves out columns that are null.
const putFields = z.strictObject({
  ...shape,
  parent_id: nullableUuid.default(null),
  priority: shape.priority.default('none'),
  due_date: shape.due_date.default(null),
  assignee_membership_id: nullableUuid.default(null),
})
const patchFields = z.strictObject({ ...shape, deleted_at: nullableTime }).partial()

const FIXED = ['org_id', 'project_id', 'parent_id', 'created_by_membership_id'] as const
const EDITABLE = [
  ...(['title', 'status_id', 'priority', 'due_date', 'position'] as const),
  'assignee_membership_id',
] as const
type Changes = Partial<Pick<TaskRow, (typeof EDITABLE)[number] | 'deleted_at'>>

export const tasks: Handler = async (ctx, op) => {
  // To the bin. The server empties it.
  if (op.op === 'DELETE') return change(ctx, op.id, { deleted_at: new Date() })
  if (op.op === 'PATCH') return change(ctx, op.id, readFields(op, patchFields))
  const values = readFields(op, putFields)
  if (await findTask(ctx, op.id)) return change(ctx, op.id, values)
  await create(ctx, op.id, values)
}

async function create(ctx: WriteContext, id: string, values: z.infer<typeof putFields>) {
  const { orgId, actor } = await projectAccess(ctx, values.project_id)
  if (values.org_id !== orgId) throw new Rejection('not_found')
  if (values.created_by_membership_id !== actor.membershipId) throw new Rejection('forbidden')

  const parent = values.parent_id === null ? null : await findTask(ctx, values.parent_id)
  if (parent === undefined || (parent && (parent.project_id !== values.project_id || parent.deleted_at))) {
    throw new Rejection('not_found')
  }
  const assigneeId = values.assignee_membership_id
  const facts = { assigneeId, parent: parent && { assigneeId: parent.assignee_membership_id } }
  if (!canCreateTask(actor, facts)) throw new Rejection('forbidden')
  // Subtasks go one level deep.
  if (parent?.parent_id) throw new Rejection('invalid')
  if (assigneeId) await requireOnProject(ctx, values, assigneeId)
  // A foreign key refuses the status of another project, or one deleted meanwhile.
  await ctx.tx`insert into tasks ${ctx.tx({ id, ...values })}`
}

async function change(ctx: WriteContext, id: string, values: Partial<TaskRow>) {
  const access = await taskAccess(ctx, id)
  const { task } = access
  if (FIXED.some((field) => values[field] !== undefined && values[field] !== task[field])) {
    throw new Rejection('invalid')
  }
  // Only what differs counts, so a full row needs no right to the fields it leaves as they are.
  const changes: Changes = Object.fromEntries(
    EDITABLE.filter((field) => values[field] !== undefined && values[field] !== task[field]).map(
      (field) => [field, values[field]],
    ),
  )
  // Two people deleted it: the first moment stays.
  if (values.deleted_at !== undefined && !values.deleted_at !== !task.deleted_at) {
    changes.deleted_at = values.deleted_at
  }
  if (Object.keys(changes).length === 0) return

  if (task.deleted_at) checkBinned(access, changes)
  else await checkLive(ctx, id, access, changes)
  await updateRow(ctx, 'tasks', id, changes)
}

/**
 * Managers restore a task, and move it to another status, or a status with tasks in the bin
 * could never be deleted. Anything else is a change of something that is gone.
 */
function checkBinned({ task, actor }: TaskAccess, changes: Changes) {
  const { deleted_at: restored, status_id: _status, ...others } = changes
  if (Object.keys(others).length > 0) throw new Rejection('not_found')
  if (!canManageProject(actor)) throw new Rejection(restored === null ? 'forbidden' : 'not_found')
  if (restored === null && task.parent_deleted) throw new Rejection('parent_deleted')
}

/** Every change must be allowed, or none is made. */
async function checkLive(
  ctx: WriteContext,
  id: string,
  { task, actor, facts, rights }: TaskAccess,
  { title, assignee_membership_id: assignee, deleted_at: deleted, ...others }: Changes,
) {
  if (title !== undefined && !rights.editText) throw new Rejection('forbidden')
  if (Object.keys(others).length > 0 && !rights.editAll) throw new Rejection('forbidden')
  if (assignee !== undefined) {
    const pickedUp = rights.pickUp && assignee === actor.membershipId
    if (!rights.assign && !pickedUp) throw new Rejection('forbidden')
    // The database only does this when a finished task is reopened.
    if (assignee) await requireOnProject(ctx, task, assignee)
  }
  if (deleted) {
    // Only policies reach the schema `private` as the user. It still answers for the user.
    const [row] = await ctx.asOwner(
      () => ctx.tx<{ touched: boolean }[]>`select private.touched_by_others(${id}) as touched`,
    )
    if (!taskRights(actor, { ...facts, ...row! }).delete) throw new Rejection('forbidden')
  }
}

/** Tasks go only to active people on the project. Seeing it as an admin is not enough. */
async function requireOnProject(
  ctx: WriteContext,
  { org_id: orgId, project_id: projectId }: Pick<TaskRow, 'org_id' | 'project_id'>,
  membershipId: string,
) {
  const found = await ctx.tx`select from project_members
    where project_id = ${projectId} and membership_id = ${membershipId}`
  if (found.length === 0) throw new Rejection('not_on_project')
  await requireActivePerson(ctx, orgId, membershipId)
}
