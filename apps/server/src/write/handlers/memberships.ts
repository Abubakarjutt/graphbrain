import { z } from 'zod'
import {
  authorize,
  nullableText,
  nullableUuid,
  readFields,
  Rejection,
  requireActivePerson,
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
  const row = await requireRow<{ org_id: string; manager_membership_id: string | null }>(
    ctx,
    'memberships',
    op.id,
    ['org_id', 'manager_membership_id'],
  )
  authorize(ctx, row.org_id, 'org.editStructure')
  const { manager_membership_id: manager } = values
  if (manager && manager !== row.manager_membership_id && manager !== op.id) {
    await requireActivePerson(ctx, row.org_id, manager)
  }
  await updateRow(ctx, 'memberships', op.id, values)
}
