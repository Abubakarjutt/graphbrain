import { z } from 'zod'
import {
  authorize,
  nullableText,
  nullableUuid,
  readFields,
  Rejection,
  requireRow,
  updateRow,
  type Handler,
} from '../handler'

// Role and status change through their own routes, only while online.
const fields = z
  .strictObject({ title: nullableText, manager_membership_id: nullableUuid })
  .partial()

export const memberships: Handler = async (ctx, op) => {
  if (op.op !== 'PATCH') throw new Rejection('forbidden')
  const values = readFields(op, fields)
  const row = await requireRow<{ org_id: string }>(ctx, 'memberships', op.id)
  authorize(ctx, row.org_id, 'org.editStructure')
  await updateRow(ctx, 'memberships', op.id, values)
}
