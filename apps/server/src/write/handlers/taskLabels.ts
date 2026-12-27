import { z } from 'zod'
import {
  findRow,
  readFields,
  Rejection,
  requireRow,
  taskAccess,
  uuid,
  type Handler,
  type WriteContext,
} from '../handler'

const putFields = z.strictObject({ org_id: uuid, project_id: uuid, task_id: uuid, label_id: uuid })
const patchFields = putFields.partial()

type Row = z.infer<typeof putFields>

const TABLE = 'task_labels'
const COLUMNS = Object.keys(putFields.shape) as (keyof Row)[]

export const taskLabels: Handler = async (ctx, op) => {
  const { tx } = ctx
  if (op.op === 'DELETE') {
    const row = await findRow<Row>(ctx, TABLE, op.id, COLUMNS)
    // Taken off by somebody else, or never stored because the label was there already (below).
    // An id the user cannot see gets the same answer.
    if (!row) return
    await editTask(ctx, row.task_id)
    await tx`delete from task_labels where id = ${op.id}`
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    if (!(await findRow<Row>(ctx, TABLE, op.id, COLUMNS))) {
      const task = await editTask(ctx, values.task_id)
      if (values.org_id !== task.org_id || values.project_id !== task.project_id) {
        throw new Rejection('not_found')
      }
      // Two people may add the same label while offline, each with their own id.
      const same = await tx`select from task_labels
        where task_id = ${values.task_id} and label_id = ${values.label_id}`
      if (same.length > 0) return
      // A foreign key refuses the label of another project, or one deleted meanwhile.
      await tx`insert into task_labels ${tx({ id: op.id, ...values })}`
      return
    }
  }

  // Nothing in it ever changes: another label is another row.
  const values = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
  await editTask(ctx, row.task_id)
  if (COLUMNS.some((field) => values[field] && values[field] !== row[field])) {
    throw new Rejection('invalid')
  }
}

async function editTask(ctx: WriteContext, id: string) {
  const { task, rights } = await taskAccess(ctx, id)
  if (task.deleted_at) throw new Rejection('not_found')
  if (!rights.editAll) throw new Rejection('forbidden')
  return task
}
