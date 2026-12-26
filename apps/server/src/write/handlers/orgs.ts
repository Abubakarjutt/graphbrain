import { z } from 'zod'
import {
  authorize,
  name,
  readFields,
  Rejection,
  requireRow,
  text,
  updateRow,
  type Handler,
} from '../handler'

const fields = z.strictObject({ name, timezone: text, currency: text }).partial()

export const orgs: Handler = async (ctx, op) => {
  if (op.op !== 'PATCH') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  await requireRow<{ id: string }>(ctx, 'orgs', op.id, ['id'])
  authorize(ctx, op.id, 'org.editSettings')
  await updateRow(ctx, 'orgs', op.id, values)
}
