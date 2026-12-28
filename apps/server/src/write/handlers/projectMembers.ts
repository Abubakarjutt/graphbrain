import { createHash } from 'node:crypto'
import { canCreateProject, LINK_NAMESPACE, type ProjectRole, type Role } from '@graphbrain/domain'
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
    const row = await findMember(ctx, op.id)
    if (!row) return requireRemoved(ctx, op.id)
    await manageProject(ctx, row.project_id)
    await tx`delete from project_members where id = ${row.id}`
    if (row.role === 'manager') keepManager(ctx, row.project_id)
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    const there = await findRow<Row>(ctx, TABLE, op.id, COLUMNS)
    if (there) {
      await manageProject(ctx, there.project_id)
      requireSame(there, values)
      // Added by two devices: this can make them a manager, but never takes the role away.
      if (values.role === 'manager') await changeRole(ctx, op.id, there, 'manager')
    } else {
      const { orgId, actor } = await manageProject(ctx, values.project_id)
      if (values.org_id !== orgId) throw new Rejection('not_found')
      // As the check in the database: nobody can take the id of somebody else.
      if (isLinkId(op.id) && linkId(values) !== op.id.toLowerCase()) throw new Rejection('invalid')
      const people = await tx<{ id: string; membership_id: string; role: ProjectRole }[]>`
        select id, membership_id, role from project_members
        where project_id = ${values.project_id}`
      // The same with another id, which the app did not make from these two.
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
    }
    return
  }

  const values = readFields(op, patchFields)
  const row = await findMember(ctx, op.id)
  if (!row) throw new Rejection('not_found')
  await manageProject(ctx, row.project_id)
  requireSame(row, values)
  if (values.role) await changeRole(ctx, row.id, row, values.role)
}

function requireSame(row: Row, values: Partial<Row>) {
  for (const field of ['org_id', 'project_id', 'membership_id'] as const) {
    if (values[field] && values[field] !== row[field]) throw new Rejection('invalid')
  }
}

/**
 * The app makes the id from the project and the person: linkId in apps/client. If somebody else had added
 * them, the row has another id, and the app goes on with its own until it synced. The database lets no
 * other row have an id made this way.
 */
async function findMember(ctx: WriteContext, id: string): Promise<(Row & { id: string }) | undefined> {
  const row = await findRow<Row>(ctx, TABLE, id, COLUMNS)
  if (row) return { ...row, id }
  if (!isLinkId(id)) return undefined
  const all = await ctx.tx<(Row & { id: string })[]>`
    select id, org_id, project_id, membership_id, role from project_members
    where org_id = any (${[...ctx.roles.keys()]}::uuid[])`
  return all.find((one) => linkId(one) === id.toLowerCase())
}

/** Version 5. Others are random, and no row can be found by them. */
const isLinkId = (id: string) => id[14] === '5'

function linkId({ project_id, membership_id }: Pick<Row, 'project_id' | 'membership_id'>) {
  const hash = createHash('sha1').update(Buffer.from(LINK_NAMESPACE, 'hex'))
  const bytes = hash.update(`${project_id}:${membership_id}`.toLowerCase()).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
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
  const events = await ctx.asOwner(
    () => ctx.tx<{ entity_id: string; project_id: string; membership_id: string }[]>`
      select entity_id, before ->> 'project_id' as project_id,
        before ->> 'membership_id' as membership_id
      from audit_events
      where org_id = any (${[...ctx.roles.keys()]}::uuid[]) and entity = ${TABLE}
        and (entity_id = ${id} or ${isLinkId(id)}) and action = 'delete'
      order by at desc`,
  )
  const event = events.find((one) => one.entity_id === id || linkId(one) === id.toLowerCase())
  if (!event) throw new Rejection('not_found')
  try {
    await manageProject(ctx, event.project_id, { archivedOk: true })
  } catch (error) {
    throw error instanceof Rejection ? new Rejection('not_found') : error
  }
}
