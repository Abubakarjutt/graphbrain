import { canCreateProject, projectKeySchema } from '@graphbrain/domain'
import { z } from 'zod'
import {
  findRow,
  keepManager,
  keepStatuses,
  manageProject,
  myMembership,
  name,
  nullableTime,
  readFields,
  Rejection,
  requireRow,
  text,
  updateRow,
  uuid,
  type Handler,
} from '../handler'

// A full row. The client leaves out columns that are null.
const putFields = z.strictObject({
  org_id: uuid,
  name,
  key: projectKeySchema,
  colour: text,
  archived_at: nullableTime.default(null),
  created_by_membership_id: uuid,
})
const patchFields = z
  .strictObject({ ...putFields.shape, archived_at: nullableTime })
  .partial()

type Row = {
  org_id: string
  name: string
  key: string
  colour: string
  archived_at: Date | null
  created_by_membership_id: string
}
const COLUMNS: (keyof Row)[] = [
  ...(['org_id', 'name', 'key', 'colour', 'archived_at', 'created_by_membership_id'] as const),
]

export const projects: Handler = async (ctx, op) => {
  // An admin does that through its own route, while online.
  if (op.op === 'DELETE') throw new Rejection('forbidden')
  if (op.op === 'PUT') {
    const { archived_at, ...values } = readFields(op, putFields)
    if (!(await findRow<Row>(ctx, 'projects', op.id, COLUMNS))) {
      const me = await myMembership(ctx, values.org_id)
      if (!me || !canCreateProject(me)) throw new Rejection('forbidden')
      if (values.created_by_membership_id !== me.membershipId) throw new Rejection('forbidden')
      // No RETURNING or ON CONFLICT: they need to read the row, which its policy does not
      // allow before the statement is over.
      await ctx.tx`insert into projects ${ctx.tx({ id: op.id, ...values })}`
      // Clients may set archived_at in an update only.
      if (archived_at) await updateRow(ctx, 'projects', op.id, { archived_at })
      // Its people and statuses follow in the same transaction.
      keepManager(ctx, op.id)
      keepStatuses(ctx, op.id)
      return
    }
  }

  const {
    org_id: orgId,
    created_by_membership_id: creator,
    ...values
  } = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const { archived } = await manageProject(ctx, op.id, { archivedOk: true })
  const row = await requireRow<Row>(ctx, 'projects', op.id, COLUMNS)
  if (orgId && orgId !== row.org_id) throw new Rejection('invalid')
  if (creator && creator !== row.created_by_membership_id) throw new Rejection('invalid')
  if (archived) {
    // Row-level security cannot compare old and new, so only this refuses it.
    const fields = ['name', 'key', 'colour'] as const
    if (fields.some((field) => values[field] !== undefined && values[field] !== row[field])) {
      throw new Rejection('project_archived')
    }
    // Two people archived it: the first date stays.
    if (values.archived_at) return
  }
  await updateRow(ctx, 'projects', op.id, values)
}
