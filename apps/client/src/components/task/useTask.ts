import { taskRights, type TaskRights } from '@graphbrain/domain'
import { useMemo } from 'react'
import { byPosition } from '../../data/access'
import { useProject } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { rightsTo, TASK_COLUMNS, type Task } from '../../lib/tasks'

export type OpenTask = Task & { deletedAt: string | null }
export type TaskInfo = {
  task: OpenTask
  parent: OpenTask | undefined
  /** The oldest first. Not those in the bin. */
  subtasks: readonly OpenTask[]
  rights: TaskRights
  /** It cannot be changed because it is in the bin. */
  binned: boolean
}

const ABOUT = `select ${TASK_COLUMNS}, t.deleted_at as deletedAt from tasks t
  where t.id = ? or t.parent_id = ? or t.id = (select parent_id from tasks where id = ?) order by t.id`
/** Whether others added something: then only a manager may delete it. As `touchedByOthers` in data/tasks.ts. */
const TOUCHED = `with one as (select ? as id, ? as me),
  these as (
    select t.id, t.created_by_membership_id as creator, t.assignee_membership_id as assignee from tasks t, one
      where t.id = one.id or (t.parent_id = one.id and t.deleted_at is null)
  )
  select 1 as id, exists (select 1 from these, one where these.id <> one.id and (creator <> me or assignee <> me))
    or exists (select 1 from comments, one where task_id in (select id from these)
      and deleted_at is null and author_membership_id <> me)
    or exists (select 1 from attachments, one where task_id in (select id from these)
      and uploader_membership_id <> me) as touched`

/** One task of the open project, with what belongs to it. Null when it is not on this device, undefined until read. */
export function useTask(id: string): TaskInfo | null | undefined {
  const { project, rights: actor, archived } = useProject()
  const rows = useRows<OpenTask>(ABOUT, [id, id, id])
  const touched = useRows<{ touched: number }>(TOUCHED, [id, actor.membershipId])
  return useMemo(() => {
    if (!rows || !touched) return undefined
    const task = rows.find((row) => row.id === id && row.projectId === project.id)
    if (!task) return null
    const parent = task.parentId === null ? undefined : rows.find((row) => row.id === task.parentId)
    const binned = task.deletedAt !== null
    const facts = {
      assigneeId: task.assigneeId,
      createdById: task.createdById,
      parentAssigneeId: parent?.assigneeId ?? null,
      isSubtask: task.parentId !== null,
      touched: touched[0]?.touched !== 0,
    }
    const closed = archived || binned
    return {
      ...{ task, parent, binned },
      subtasks: rows
        .filter((row) => row.parentId === id && row.deletedAt === null)
        .sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || byPosition(a, b)),
      rights: closed ? rightsTo(task, parent, actor, true) : taskRights(actor, facts),
    }
  }, [rows, touched, id, project.id, actor, archived])
}
