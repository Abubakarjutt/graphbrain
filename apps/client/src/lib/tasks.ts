import { PRIORITIES, taskRights, type Actor, type Priority, type TaskRights } from '@graphbrain/domain'
import { useMemo } from 'react'
import { byPosition } from '../data/access'
import type { Colour } from '../data/projects'
import { useCompany } from './company'
import { endOfWeek, todayIn } from './days'
import { useNow } from './now'
import type { Status } from './projects'
import { useRows } from './rows'

/** Unchanged tasks stay the same object. */
export type Task = {
  id: string
  projectId: string
  parentId: string | null
  /** Null until it is uploaded. */
  number: number | null
  title: string
  statusId: string
  priority: Priority
  dueDate: string | null
  assigneeId: string | null
  createdById: string
  position: string
  /** Null until it is uploaded. */
  createdAt: string | null
  /** How many comments. */
  talk: number
  files: number
  /** The ids, as JSON. */
  labels: string
}

/** What a query has to select from `tasks t` for a Task. */
export const TASK_COLUMNS = `t.id, t.project_id as projectId, t.parent_id as parentId, t.number, t.title, t.status_id as statusId,
    t.priority, t.due_date as dueDate, t.assignee_membership_id as assigneeId, t.created_by_membership_id as createdById,
    t.position, t.created_at as createdAt,
    (select count(*) from comments c where c.task_id = t.id and c.deleted_at is null) as talk,
    (select count(*) from attachments a where a.task_id = t.id) as files,
    (select json_group_array(label_id) from (select distinct label_id from task_labels l where l.task_id = t.id order by label_id)) as labels`
const OF_PROJECT = `select ${TASK_COLUMNS} from tasks t where t.project_id = ? and t.deleted_at is null order by t.id`

export const labelIds = (task: Pick<Task, 'labels'>) => JSON.parse(task.labels) as string[]

/** "WEB-12". A task made on this device has no number before it is uploaded. */
export const taskName = (task: Pick<Task, 'number'>, projectKey: string) =>
  task.number === null ? 'New task' : `${projectKey}-${task.number}`

export type ProjectTasks = {
  byId: ReadonlyMap<string, Task>
  /** Those that are no subtask, in the order of a column. */
  top: readonly Task[]
  /** By the task they belong to, the oldest first. */
  subtasks: ReadonlyMap<string, readonly Task[]>
}

const nullsLast = <T extends string | number>(a: T | null, b: T | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1

export function arrange(rows: readonly Task[]): ProjectTasks {
  const byId = new Map(rows.map((task) => [task.id, task]))
  const subtasks = new Map<string, Task[]>()
  const top: Task[] = []
  for (const task of rows) {
    if (task.parentId === null || !byId.has(task.parentId)) top.push(task)
    else subtasks.set(task.parentId, [...(subtasks.get(task.parentId) ?? []), task])
  }
  for (const some of subtasks.values()) some.sort((a, b) => nullsLast(a.number, b.number) || byPosition(a, b))
  return { byId, top: top.sort(byPosition), subtasks }
}

/** Everything in a project that is not in its bin. Undefined until read. */
export function useProjectTasks(projectId: string): ProjectTasks | undefined {
  const rows = useRows<Task>(OF_PROJECT, [projectId])
  return useMemo(() => rows && arrange(rows), [rows])
}

// The board --------------------------------------------------------------------------------

export type Column = { status: Status; tasks: readonly Task[] }
/** As `moveTask` takes it: right after `before`, or else right before `after`, or else last. */
export type Move = { id: string; statusId: string; before: string | null; after: string | null }

/** With `move` where it goes, although that is not stored yet. */
export function columnsOf(statuses: readonly Status[], tasks: readonly Task[], move: Move | null = null): Column[] {
  const known = new Set(statuses.map(({ id }) => id))
  const place = (task: Task) => (known.has(task.statusId) ? task.statusId : statuses[0]?.id)
  const moved = move && tasks.find(({ id }) => id === move.id)
  return statuses.map((status) => {
    const here = tasks.filter((task) => task !== moved && place(task) === status.id)
    if (moved && move.statusId === status.id) {
      const before = here.findIndex((task) => task.id === move.before)
      const after = here.findIndex((task) => task.id === move.after)
      let at = before >= 0 ? before + 1 : after >= 0 ? after : here.length
      // Where the neighbours share a position there is no room between them: it goes after both, as placeFor stores it.
      while (at > 0 && at < here.length && here[at].position === here[at - 1].position) at += 1
      here.splice(at, 0, moved)
    }
    return { status, tasks: here }
  })
}

export type Lane = { id: string; left: number; right: number; cards: { id: string; top: number; bottom: number }[] }

/** Where a card goes that is let go of at this point. */
export function slotAt(lanes: readonly Lane[], id: string, x: number, y: number): Omit<Move, 'id'> | null {
  const away = ({ left, right }: Lane) => Math.max(left - x, x - right, 0)
  const lane = lanes.reduce<Lane | null>((best, one) => (best && away(best) <= away(one) ? best : one), null)
  if (!lane) return null
  const cards = lane.cards.filter((card) => card.id !== id)
  const at = cards.findIndex(({ top, bottom }) => y < (top + bottom) / 2)
  const index = at < 0 ? cards.length : at
  return { statusId: lane.id, before: cards[index - 1]?.id ?? null, after: cards[index]?.id ?? null }
}

// Filters ----------------------------------------------------------------------------------

export const DUE_CHOICES = { late: 'Overdue', week: 'Due this week', none: 'No due date' }
export type DueChoice = keyof typeof DUE_CHOICES
export type Filters = {
  /** Memberships, and '' for no one. */
  who: ReadonlySet<string>
  status: ReadonlySet<string>
  priority: ReadonlySet<Priority>
  label: ReadonlySet<string>
  due: ReadonlySet<DueChoice>
}
const none: ReadonlySet<never> = new Set()
export const NO_FILTERS: Filters = { who: none, status: none, priority: none, label: none, due: none }
export const filterCount = (filters: Filters) => Object.values(filters).reduce((n, { size }) => n + size, 0)

const isDue: Record<DueChoice, (due: string | null, today: string, finished: boolean) => boolean> = {
  late: (due, today, finished) => due !== null && due < today && !finished,
  week: (due, today) => due !== null && due >= today && due <= endOfWeek(today),
  none: (due) => due === null,
}

/** What the filters look at. */
export type Filterable = Pick<Task, 'assigneeId' | 'statusId' | 'priority' | 'labels' | 'dueDate'>

/** One of the choices of each kind that has any. */
export function matches(task: Filterable, filters: Filters, { today, finished }: { today: string; finished: boolean }): boolean {
  const { who, status, priority, label, due } = filters
  return (
    (who.size === 0 || who.has(task.assigneeId ?? '')) &&
    (status.size === 0 || status.has(task.statusId)) &&
    (priority.size === 0 || priority.has(task.priority)) &&
    (label.size === 0 || labelIds(task).some((id) => label.has(id))) &&
    (due.size === 0 || [...due].some((choice) => isDue[choice](task.dueDate, today, finished)))
  )
}

/** A task stays when one of its subtasks matches. */
export const shownIn = ({ top, subtasks }: ProjectTasks, test: ((task: Task) => boolean) | null): readonly Task[] =>
  test ? top.filter((task) => test(task) || subtasks.get(task.id)?.some(test)) : top

// My tasks ---------------------------------------------------------------------------------

export type MyTask = Task & {
  projectName: string
  projectKey: string
  projectColour: Colour
  parentTitle: string | null
}
const MINE = `select ${TASK_COLUMNS}, p.name as projectName, p.key as projectKey, p.colour as projectColour, parent.title as parentTitle
  from tasks t join projects p on p.id = t.project_id and p.archived_at is null
    join project_statuses s on s.id = t.status_id and s.category <> 'finished'
    left join tasks parent on parent.id = t.parent_id
  where t.org_id = ? and t.assignee_membership_id = ? and t.deleted_at is null order by t.id`

/** The soonest first, then the most urgent, then the oldest. */
export const byUrgency = (a: Task, b: Task) =>
  nullsLast(a.dueDate, b.dueDate) ||
  PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) ||
  nullsLast(a.createdAt, b.createdAt) ||
  byPosition(a, b)

/** What is assigned to me and not finished, in all projects that are not archived. */
export function useMyTasks(): readonly MyTask[] | undefined {
  const { id, membershipId } = useCompany()
  const rows = useRows<MyTask>(MINE, [id, membershipId])
  return useMemo(() => rows && [...rows].sort(byUrgency), [rows])
}

export const DUE_GROUPS = { late: 'Overdue', today: 'Today', week: 'This week', later: 'Later', none: 'No date' }
export function dueGroup(due: string | null, today: string): keyof typeof DUE_GROUPS {
  if (due === null) return 'none'
  return due < today ? 'late' : due === today ? 'today' : due <= endOfWeek(today) ? 'week' : 'later'
}

/** The day it is for this person: in their time zone, or else in that of the company. */
export function useToday(): string {
  const { personTimezone, timezone } = useCompany()
  return todayIn(personTimezone ?? timezone, useNow())
}

/** Of all projects that are not archived, by project and in the order of the columns. */
export function useAllStatuses(): ReadonlyMap<string, readonly Status[]> | undefined {
  const { id } = useCompany()
  const rows = useRows<Status & { projectId: string }>(
    `select id, project_id as projectId, name, category, colour, position from project_statuses
      where org_id = ? order by id`,
    [id],
  )
  return useMemo(() => {
    if (!rows) return undefined
    const all = new Map<string, Status[]>()
    for (const row of rows.toSorted(byPosition)) all.set(row.projectId, [...(all.get(row.projectId) ?? []), row])
    return all
  }, [rows])
}

// Rights -----------------------------------------------------------------------------------

const NOTHING: TaskRights = { editAll: false, editText: false, assign: false, pickUp: false, addSubtask: false, delete: false }

/** All but `delete`, which depends on what others added: the data layer looks that up. */
export function rightsTo(task: Task, parent: Task | undefined, actor: Actor, archived: boolean): TaskRights {
  if (archived) return NOTHING
  return taskRights(actor, {
    assigneeId: task.assigneeId,
    createdById: task.createdById,
    parentAssigneeId: parent?.assigneeId ?? null,
    isSubtask: task.parentId !== null,
    touched: true,
  })
}

/** For somebody who may not change it, or with `assigning` may not give it away. */
export function whyNot(
  task: Task,
  { archived, me, nameOf, assigning }: { archived: boolean; me: string; nameOf: (id: string) => string | undefined; assigning?: boolean },
): string {
  if (archived) return 'This project is archived. Nothing in it can change.'
  if (task.assigneeId === null) return 'Nobody is assigned yet. Pick it up to change it.'
  if (assigning && task.assigneeId === me) return 'Only a project manager can give your task to somebody else.'
  return `Only ${nameOf(task.assigneeId) ?? 'its assignee'} or a project manager can change this.`
}
