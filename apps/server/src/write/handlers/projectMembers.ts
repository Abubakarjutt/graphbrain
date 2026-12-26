import { canCreateProject, type ProjectRole, type Role } from '@graphbrain/domain'
import { z } from 'zod'
import {
  findRow,
  keepManager,
  manageProject,
  readFields,
  Rejection,
  requireActivePerson,
  requireRow,
  updateRow,
  uuid,
  type Handler,
  type WriteContext,
} from '../handler'

const putFields = z.strictObject({
  org_id: uuid,
  project_id: uuid,
  membership_id: uuid,
  role: z.enum(['manager', 'member']),
})
const patchFields = putFields.partial()

type Row = { org_id: string; project_id: string; membership_id: string; role: ProjectRole }

const TABLE = 'project_members'
const COLUMNS: (keyof Row)[] = ['org_id', 'project_id', 'membership_id', 'role']

export const projectMembers: Handler = async (ctx, op) => {
  const { tx } = ctx
  if (op.op === 'DELETE') {
    const row = await findRow<Row>(ctx, TABLE, op.id, COLUMNS)
    if (!row) return requireRemoved(ctx, op.id)
    await manageProject(ctx, row.project_id)
    await tx`delete from project_members where id = ${op.id}`
    if (row.role === 'manager') keepManager(ctx, row.project_id)
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    if (!(await findRow<Row>(ctx, TABLE, op.id, COLUMNS))) {
      const { orgId, actor } = await manageProject(ctx, values.project_id)
      if (values.org_id !== orgId) throw new Rejection('not_found')
      const people = await tx<{ id: string; membership_id: string; role: ProjectRole }[]>`
        select id, membership_id, role from project_members
        where project_id = ${values.project_id}`
      // Two people may add the same person while offline, each with their own id. That can
      // make them a manager, but never takes the role away.
      const same = people.find((person) => person.membership_id === values.membership_id)
      if (same) {
        if (values.role === 'manager') await changeRole(ctx, same.id, { ...values, ...same }, 'manager')
        return
      }
      await requireActivePerson(ctx, orgId, values.membership_id)
      if (values.role === 'manager') await requireMayManage(ctx, values.membership_id)
      // A project starts with its creator as the manager. They lose their hold on it as soon
      // as it has somebody else.
      const [project] = await tx<{ created_by_membership_id: string }[]>`
        select created_by_membership_id from projects where id = ${values.project_id}`
      const starting =
        people.length === 0 && project?.created_by_membership_id === actor.membershipId
      if (
        starting &&
        (values.membership_id !== actor.membershipId || values.role !== 'manager')
      ) {
        throw new Rejection('invalid')
      }
      await tx`insert into project_members ${tx({ id: op.id, ...values })}`
      return
    }
  }

  const values = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
  await manageProject(ctx, row.project_id)
  for (const field of ['org_id', 'project_id', 'membership_id'] as const) {
    if (values[field] && values[field] !== row[field]) throw new Rejection('invalid')
  }
  if (values.role) await changeRole(ctx, op.id, row, values.role)
}

async function changeRole(ctx: WriteContext, id: string, row: Row, role: ProjectRole) {
  if (role === row.role) return
  if (role === 'manager') {
    await requireActivePerson(ctx, row.org_id, row.membership_id)
    await requireMayManage(ctx, row.membership_id)
  } else {
    keepManager(ctx, row.project_id)
  }
  await updateRow(ctx, TABLE, id, { role })
}

/** A manager is an admin or has the permission, and is never a guest: as for creating one. */
async function requireMayManage(ctx: WriteContext, membershipId: string) {
  const person = await requireRow<{ role: Role; can_manage_projects: boolean }>(
    ctx,
    'memberships',
    membershipId,
    ['role', 'can_manage_projects'],
  )
  const may = canCreateProject({
    orgRole: person.role,
    canManageProjects: person.can_manage_projects,
  })
  if (!may) throw new Rejection('forbidden')
}

/**
 * Somebody else removed them first, which is what this author wanted. Only for who manages
 * the project; for others there never was such a row.
 */
async function requireRemoved(ctx: WriteContext, id: string) {
  const [event] = await ctx.asOwner(
    () => ctx.tx<{ project_id: string }[]>`
      select before ->> 'project_id' as project_id from audit_events
      where org_id = any (${[...ctx.roles.keys()]}::uuid[]) and entity = ${TABLE}
        and entity_id = ${id} and action = 'delete'
      order by at desc limit 1`,
  )
  if (!event) throw new Rejection('not_found')
  try {
    await manageProject(ctx, event.project_id, { archivedOk: true })
  } catch (error) {
    throw error instanceof Rejection ? new Rejection('not_found') : error
  }
}
