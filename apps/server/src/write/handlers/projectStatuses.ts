import { positionSchema, STATUS_CATEGORIES, type StatusCategory } from '@graphbrain/domain'
import { z } from 'zod'
import {
  findRow,
  keepStatuses,
  manageProject,
  name,
  readFields,
  Rejection,
  requireRow,
  text,
  updateRow,
  uuid,
  type Handler,
} from '../handler'

const putFields = z.strictObject({
  org_id: uuid,
  project_id: uuid,
  name,
  category: z.enum(STATUS_CATEGORIES),
  colour: text,
  position: positionSchema,
})
const patchFields = putFields.partial()

type Row = { org_id: string; project_id: string; category: StatusCategory }

const TABLE = 'project_statuses'
const COLUMNS: (keyof Row)[] = ['org_id', 'project_id', 'category']

export const projectStatuses: Handler = async (ctx, op) => {
  const { tx } = ctx
  if (op.op === 'DELETE') {
    const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
    await manageProject(ctx, row.project_id)
    // The client moves them to another status first, in the same transaction. Tasks in the
    // bin count too, because they can be restored.
    const inUse = await tx`select from tasks
      where project_id = ${row.project_id} and status_id = ${op.id} limit 1`
    if (inUse.length > 0) throw new Rejection('invalid')
    await tx`delete from project_statuses where id = ${op.id}`
    keepStatuses(ctx, row.project_id)
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    if (!(await findRow<Row>(ctx, TABLE, op.id, COLUMNS))) {
      const { orgId } = await manageProject(ctx, values.project_id)
      if (values.org_id !== orgId) throw new Rejection('not_found')
      await tx`insert into project_statuses ${tx({ id: op.id, ...values })}`
      return
    }
  }

  const { org_id: orgId, project_id: projectId, ...values } = readFields(
    op,
    op.op === 'PUT' ? putFields : patchFields,
  )
  const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
  await manageProject(ctx, row.project_id)
  if (orgId && orgId !== row.org_id) throw new Rejection('invalid')
  if (projectId && projectId !== row.project_id) throw new Rejection('invalid')
  await updateRow(ctx, TABLE, op.id, values)
  if (values.category && values.category !== row.category) keepStatuses(ctx, row.project_id)
}
