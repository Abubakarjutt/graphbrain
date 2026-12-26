import { z } from 'zod'
import {
  flag,
  name,
  nullableText,
  readFields,
  Rejection,
  text,
  updateRow,
  type Handler,
} from '../handler'

const fields = z
  .strictObject({
    full_name: name,
    avatar_path: nullableText,
    timezone: text,
    email_notifications: flag,
  })
  .partial()

/** Everyone may edit their own profile, also without a company. */
export const profiles: Handler = async (ctx, op) => {
  if (op.op !== 'PATCH') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  if (op.id !== ctx.userId) throw new Rejection('not_found')
  await updateRow(ctx, 'profiles', op.id, values)
}
