import { z } from 'zod'
import {
  authorize,
  findRow,
  readFields,
  Rejection,
  requireActivePerson,
  requireOpenDepartment,
  requireRow,
  updateRow,
  uuid,
  type Handler,
} from '../handler'

const putFields = z.strictObject({ org_id: uuid, department_id: uuid, membership_id: uuid })
const patchFields = putFields.partial()

type Row = { org_id: string; department_id: string; membership_id: string }

const TABLE = 'department_members'
const COLUMNS: (keyof Row)[] = ['org_id', 'department_id', 'membership_id']

export const departmentMembers: Handler = async (ctx, op) => {
  const { tx } = ctx
  if (op.op === 'DELETE') {
    const row = await findRow<Row>(ctx, TABLE, op.id, COLUMNS)
    if (!row) {
      // Somebody else removed them first, which is what this author wanted.
      if (await ctx.wasDeleted(TABLE, op.id, 'org.editStructure')) return
      throw new Rejection('not_found')
    }
    authorize(ctx, row.org_id, 'org.editStructure')
    await tx`delete from department_members where id = ${op.id}`
    return
  }

  if (op.op === 'PUT') {
    const values = readFields(op, putFields)
    authorize(ctx, values.org_id, 'org.editStructure')
    if (!(await findRow<Row>(ctx, TABLE, op.id, COLUMNS))) {
      // Two people may add the same person while offline, each with their own id.
      const [same] = await tx`select from department_members
        where org_id = ${values.org_id} and department_id = ${values.department_id}
          and membership_id = ${values.membership_id}`
      if (same) return
      await requireOpenDepartment(ctx, values.org_id, values.department_id)
      await requireActivePerson(ctx, values.org_id, values.membership_id)
      await tx`insert into department_members ${tx({ id: op.id, ...values })}`
      return
    }
  }

  const { org_id: orgId, ...values } = readFields(op, op.op === 'PUT' ? putFields : patchFields)
  const row = await requireRow<Row>(ctx, TABLE, op.id, COLUMNS)
  authorize(ctx, row.org_id, 'org.editStructure')
  if (orgId && orgId !== row.org_id) throw new Rejection('invalid')
  if (values.department_id && values.department_id !== row.department_id) {
    await requireOpenDepartment(ctx, row.org_id, values.department_id)
  }
  if (values.membership_id && values.membership_id !== row.membership_id) {
    await requireActivePerson(ctx, row.org_id, values.membership_id)
  }
  await updateRow(ctx, TABLE, op.id, values)
}
