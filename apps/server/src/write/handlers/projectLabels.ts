import { z } from 'zod'
import {
  findRow,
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

const putFields = z.strictObject({ org_id: uuid, project_id: uuid, name, colour: text })
const patchFields = putFields.partial()

type Row = { org_id: string; project_id: string }

const TABLE = 'project_labels'
const COLUMNS: (keyof Row)[] = ['org_id', 'project_id']

export const projectLabels: Handler = async (ctx, op) => {
  const { tx } = ctx
  if (op.op === 'DELETE') {
    const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
    await manageProject(ctx, row.project_id)
    // Tasks lose the label with it.
    await tx`delete from project_labels where id = ${op.id}`
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    if (!(await findRow<Row>(ctx, TABLE, op.id, COLUMNS))) {
      const { orgId } = await manageProject(ctx, values.project_id)
      if (values.org_id !== orgId) throw new Rejection('not_found')
      await tx`insert into project_labels ${tx({ id: op.id, ...values })}`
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
}
