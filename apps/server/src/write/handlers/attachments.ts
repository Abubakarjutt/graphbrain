import { canAttachFile, canRemoveAttachment, MAX_FILE_BYTES } from '@graphbrain/domain'
import { z } from 'zod'
import {
  findRow,
  liveTask,
  readFields,
  Rejection,
  requireRow,
  text,
  uuid,
  type Handler,
  type WriteContext,
} from '../handler'

const putFields = z.strictObject({
  org_id: uuid,
  project_id: uuid,
  task_id: uuid,
  uploader_membership_id: uuid,
  name: text.min(1),
  size: z.int().min(0).max(MAX_FILE_BYTES),
  mime_type: text,
  path: text,
})
const patchFields = putFields.partial()

type Values = z.infer<typeof putFields>
/** Postgres returns bigint as text. */
type Row = Omit<Values, 'size'> & { size: string }

const TABLE = 'attachments'
const COLUMNS = Object.keys(putFields.shape) as (keyof Values)[]

/** The rows only. The device uploads the file itself, and routes/sync.ts removes it. */
export const attachments: Handler = async (ctx, op) => {
  if (op.op === 'DELETE') {
    const row = await findRow<Row>(ctx, TABLE, op.id, COLUMNS)
    // Somebody else was faster, or it was never accepted. An id the user cannot see gets the
    // same answer.
    if (!row) return
    const { actor } = await liveTask(ctx, row.task_id)
    if (!canRemoveAttachment(actor, row.uploader_membership_id)) throw new Rejection('forbidden')
    await ctx.tx`delete from attachments where id = ${op.id}`
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    if (!(await findRow<Row>(ctx, TABLE, op.id, COLUMNS))) return create(ctx, op.id, values)
  }

  // Nothing in it ever changes: another file is another row.
  const values = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
  await liveTask(ctx, row.task_id)
  if (COLUMNS.some((field) => values[field] !== undefined && String(values[field]) !== row[field])) {
    throw new Rejection('invalid')
  }
}

async function create(ctx: WriteContext, id: string, values: Values) {
  const { task, actor } = await liveTask(ctx, values.task_id)
  if (values.org_id !== task.org_id || values.project_id !== task.project_id) {
    throw new Rejection('not_found')
  }
  if (!canAttachFile(actor) || values.uploader_membership_id !== actor.membershipId) {
    throw new Rejection('forbidden')
  }
  // Or the row would open the file of another one. The database checks it too.
  if (values.path !== [task.org_id, task.project_id, values.task_id, id].join('/')) {
    throw new Rejection('invalid')
  }
  await ctx.tx`insert into attachments ${ctx.tx({ id, ...values })}`
}
