import { randomUUID } from 'node:crypto'
import { sql, type Person } from './stack'

export type SeedTask = { title: string; status?: number; position?: string; assignee?: string; parent?: number } & Partial<
  Record<'priority' | 'due', string>
>

/**
 * A project "Website" (WEB) with the usual four statuses, `manager` and `members`, by membership. `parent` is
 * the index of an earlier task. Returns the ids of the tasks.
 */
export async function seedProject(orgId: string, manager: string, members: string[], tasks: SeedTask[]) {
  const id = randomUUID()
  const statuses = ['To do', 'In progress', 'In review', 'Done'].map((name, i) => ({ id: randomUUID(), name, position: 'KPUZ'[i]! }))
  const rows = tasks.map((task) => ({ ...task, id: randomUUID() }))
  await sql.begin(async (tx) => {
    await tx`insert into projects (id, org_id, name, key, colour, created_by_membership_id)
      values (${id}, ${orgId}, 'Website', 'WEB', 'amber', ${manager})`
    await tx`insert into project_statuses ${tx(
      statuses.map((status, i) => ({
        ...{ ...status, org_id: orgId, project_id: id, colour: ['stone', 'amber', 'sky', 'sage'][i]! },
        category: ['not_started', 'in_progress', 'in_progress', 'finished'][i]!,
      })),
    )}`
    await tx`insert into project_members ${tx(
      [manager, ...members].map((one, i) => ({
        ...{ id: randomUUID(), org_id: orgId, project_id: id, membership_id: one, role: i === 0 ? 'manager' : 'member' },
      })),
    )}`
    const all = rows.map(({ id: taskId, title, status = 0, position = 'V', assignee = null, parent, priority = 'none', due = null }) => ({
      ...{ id: taskId, org_id: orgId, project_id: id, title, position, priority, due_date: due, number: 0 },
      ...{ status_id: statuses[status]!.id, assignee_membership_id: assignee, created_by_membership_id: manager },
      parent_id: parent === undefined ? null : rows[parent]!.id,
    }))
    // Parents first.
    for (const some of [all.filter((one) => !one.parent_id), all.filter((one) => one.parent_id)]) {
      if (some.length) await tx`insert into tasks ${tx(some)}`
    }
  })
  return { id, statuses, tasks: rows.map((row) => row.id) }
}

export const membershipOf = async ({ id }: Pick<Person, 'id'>) =>
  (await sql`select id from memberships where user_id = ${id}`)[0]!.id as string
