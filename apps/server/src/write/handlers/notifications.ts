import { z } from 'zod'
import {
  findRow,
  nullableTime,
  readFields,
  Rejection,
  updateRow,
  type Handler,
} from '../handler'

const fields = z.strictObject({ read_at: nullableTime }).partial()

/** The server writes them. People see and mark only their own, which row-level security ensures. */
export const notifications: Handler = async (ctx, op) => {
  if (op.op !== 'PATCH') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  // Gone with its task, or its project is out of sight. The others in the transaction still count.
  if (!(await findRow<{ id: string }>(ctx, 'notifications', op.id, ['id']))) return
  await updateRow(ctx, 'notifications', op.id, values)
}
