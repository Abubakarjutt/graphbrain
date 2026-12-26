import { z } from 'zod'
import {
  nullableTime,
  readFields,
  Rejection,
  requireRow,
  updateRow,
  type Handler,
} from '../handler'

const fields = z.strictObject({ dismissed_at: nullableTime }).partial()

/** People see and dismiss only their own, which row-level security ensures. */
export const writeRejections: Handler = async (ctx, op) => {
  if (op.op !== 'PATCH') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  await requireRow<{ id: string }>(ctx, 'write_rejections', op.id, ['id'])
  await updateRow(ctx, 'write_rejections', op.id, values)
}
