import { z } from 'zod'
import {
  authorize,
  findRow,
  name,
  nullableTime,
  nullableUuid,
  readFields,
  Rejection,
  requireActivePerson,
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

type Row = {
  org_id: string
  parent_id: string | null
  lead_membership_id: string | null
  archived_at: Date | null
}
const COLUMNS: (keyof Row)[] = ['org_id', 'parent_id', 'lead_membership_id', 'archived_at']

export const departments: Handler = async (ctx, op) => {
  if (op.op === 'DELETE') throw new Rejection('forbidden') // they are archived instead
  if (op.op === 'PUT') {
    const { org_id: orgId, archived_at, ...values } = readFields(op, putFields)
    authorize(ctx, orgId, 'org.editStructure')
    const row = await findRow<Row>(ctx, 'departments', op.id, COLUMNS)
    if (!row) {
      if (values.parent_id) await requireOpenDepartment(ctx, orgId, values.parent_id)
      if (values.lead_membership_id) await requireActivePerson(ctx, orgId, values.lead_membership_id)
      await ctx.tx`insert into departments ${ctx.tx({ id: op.id, org_id: orgId, ...values })}`
      // Clients may set archived_at in an update only.
      if (archived_at) await updateRow(ctx, 'departments', op.id, { archived_at })
      return
    }
  }

  const { org_id: orgId, ...values } = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const row = await requireRow<Row>(ctx, 'departments', op.id, COLUMNS)
  authorize(ctx, row.org_id, 'org.editStructure')
  if (orgId && orgId !== row.org_id) throw new Rejection('invalid')
  if (values.parent_id && values.parent_id !== row.parent_id && values.parent_id !== op.id) {
    await requireOpenDepartment(ctx, row.org_id, values.parent_id)
  }
  if (values.lead_membership_id && values.lead_membership_id !== row.lead_membership_id) {
    await requireActivePerson(ctx, row.org_id, values.lead_membership_id)
  }
  if (values.archived_at && !row.archived_at) {
    const inside = await ctx.tx`select from departments
      where org_id = ${row.org_id} and parent_id = ${op.id} and archived_at is null limit 1`
    if (inside.length > 0) throw new Rejection('has_departments')
  }
  await updateRow(ctx, 'departments', op.id, values)
}
