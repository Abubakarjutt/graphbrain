import { z } from 'zod'
import {
  nullableTime,
  readFields,
  Rejection,
  requireRow,
  updateRow,
  type Handler,
} from '../handler'

const fields = z.strictObject({ read_at: nullableTime }).partial()

/** The server writes them. People see and mark only their own, which row-level security ensures. */
export const notifications: Handler = async (ctx, op) => {
  if (op.op !== 'PATCH') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  await requireRow<{ id: string }>(ctx, 'notifications', op.id, ['id'])
  await updateRow(ctx, 'notifications', op.id, values)
}
