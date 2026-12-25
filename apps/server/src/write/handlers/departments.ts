import { z } from 'zod'
import {
  authorize,
  findRow,
  name,
  nullableTime,
  nullableUuid,
  readFields,
  Rejection,
  requireOpenDepartment,
  requireRow,
  updateRow,
  uuid,
  type Handler,
} from '../handler'

const patchFields = z
  .strictObject({
    org_id: uuid,
    name,
    parent_id: nullableUuid,
    lead_membership_id: nullableUuid,
    archived_at: nullableTime,
  })
  .partial()

// A full row. The client leaves out columns that are null.
const putFields = z.strictObject({
  org_id: uuid,
  name,
  parent_id: nullableUuid.default(null),
  lead_membership_id: nullableUuid.default(null),
  archived_at: nullableTime.default(null),
})

type Row = { org_id: string; parent_id: string | null }

export const departments: Handler = async (ctx, op) => {
  if (op.op === 'DELETE') throw new Rejection('forbidden') // they are archived instead
  if (op.op === 'PUT') {
    const { org_id: orgId, archived_at, ...values } = readFields(op, putFields)
    authorize(ctx, orgId, 'org.editStructure')
    const row = await findRow<Row>(ctx, 'departments', op.id)
    if (!row) {
      if (values.parent_id) await requireOpenDepartment(ctx, orgId, values.parent_id)
      await ctx.tx`insert into departments ${ctx.tx({ id: op.id, org_id: orgId, ...values })}`
      // Clients may set archived_at in an update only.
      if (archived_at) await updateRow(ctx, 'departments', op.id, { archived_at })
      return
    }
  }

  const { org_id: orgId, ...values } = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const row = await requireRow<Row>(ctx, 'departments', op.id)
  authorize(ctx, row.org_id, 'org.editStructure')
  if (orgId && orgId !== row.org_id) throw new Rejection('invalid')
  if (values.parent_id && values.parent_id !== row.parent_id && values.parent_id !== op.id) {
    await requireOpenDepartment(ctx, row.org_id, values.parent_id)
  }
  await updateRow(ctx, 'departments', op.id, values)
}
