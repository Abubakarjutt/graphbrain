import {
  canCreateTask,
  canManageProject,
  dueDateSchema,
  prioritySchema,
  taskRights,
  taskTitleSchema,
  type Priority,
  type TaskFacts,
  type TaskRights,
} from '@graphbrain/domain'
import type { Transaction } from '@powersync/common'
import { byPosition, placeFor, projectAccess, type Placed } from './access'
import { activePerson, check, NOT_ALLOWED, Refused, save, update, type Actor, type Me, type Outcome } from './actions'

type TaskRow = {
  id: string
  project_id: string
  parent_id: string | null
  status_id: string
  assignee_membership_id: string | null
  created_by_membership_id: string
  position: string
  deleted_at: string | null
}

const findTask = (tx: Transaction, orgId: string, id: string) =>
  tx.getOptional<TaskRow>(
    `select id, project_id, parent_id, status_id, assignee_membership_id, created_by_membership_id, position, deleted_at
      from tasks where id = ? and org_id = ?`,
    [id, orgId],
  )

/** The task, and what this person may do with it. Also one in the bin, which `liveTask` refuses. */
async function taskAccess(tx: Transaction, me: Me, orgId: string, id: string) {
  const task = await findTask(tx, orgId, id)
  if (!task) throw new Refused('This task no longer exists.')
  const { rights: actor } = await projectAccess(tx, me, { orgId, projectId: task.project_id })
  const parent = task.parent_id === null ? null : await findTask(tx, orgId, task.parent_id)
  const facts: TaskFacts = {
    assigneeId: task.assignee_membership_id,
    createdById: task.created_by_membership_id,
    parentAssigneeId: parent?.assignee_membership_id ?? null,
    isSubtask: task.parent_id !== null,
    touched: await touchedByOthers(tx, id, me.membershipId),
  }
  return { task, parent, actor, facts, rights: taskRights(actor, facts) }
}

export async function liveTask(tx: Transaction, me: Me, orgId: string, id: string) {
  const access = await taskAccess(tx, me, orgId, id)
  if (access.task.deleted_at) throw new Refused('This task was deleted.')
  return access
}

/** As private.touched_by_others in the database. */
async function touchedByOthers(tx: Transaction, task: string, me: string): Promise<boolean> {
  const { touched } = await tx.get<{ touched: number }>(
    `with these as (
        select id, created_by_membership_id as creator, assignee_membership_id as assignee from tasks
          where id = ? or (parent_id = ? and deleted_at is null)
      )
      select exists (select 1 from these where id <> ? and (creator <> ? or assignee <> ?))
        or exists (select 1 from comments where task_id in (select id from these)
          and deleted_at is null and author_membership_id <> ?)
        or exists (select 1 from attachments where task_id in (select id from these)
          and uploader_membership_id <> ?) as touched`,
    [task, task, task, me, me, me, me],
  )
  return touched === 1
}

/** Tasks go only to active people on the project. Seeing it as an admin is not enough. */
async function requireOnProject(tx: Transaction, me: Me, orgId: string, projectId: string, id: string) {
  await activePerson(tx, orgId, id)
  const found = await tx.getOptional('select id from project_members where project_id = ? and membership_id = ?', [
    projectId,
    id,
  ])
  if (found) return
  throw new Refused(`${id === me.membershipId ? 'You are' : 'This person is'} not on the project, so cannot have a task in it.`)
}

async function requireStatus(tx: Transaction, projectId: string, id: string) {
  const found = await tx.getOptional('select id from project_statuses where id = ? and project_id = ?', [id, projectId])
  if (!found) throw new Refused('This status no longer exists.')
}

const inStatus = (tx: Transaction, projectId: string, statusId: string) =>
  tx.getAll<Placed>(
    'select id, position from tasks where project_id = ? and status_id = ? and deleted_at is null',
    [projectId, statusId],
  )

/**
 * Goes last in its status, by default the first one for work not started. The server gives it a number,
 * so until it has been there it has none.
 */
export const createTask = (
  actor: Actor,
  {
    projectId,
    title,
    parentId = null,
    statusId,
    assigneeId = null,
    dueDate = null,
    priority = 'none',
  }: {
    projectId: string
    title: string
    parentId?: string | null
    statusId?: string
    assigneeId?: string | null
    dueDate?: string | null
    priority?: Priority
  },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { orgId } = actor
    const checked = check(taskTitleSchema, title, 'title')
    const { rights } = await projectAccess(tx, me, { orgId, projectId })
    const parent = parentId === null ? null : await findTask(tx, orgId, parentId)
    if (parent === undefined || (parentId !== null && parent?.project_id !== projectId)) {
      throw new Refused('The task it belongs to no longer exists.')
    }
    if (parent?.deleted_at) throw new Refused('The task it belongs to was deleted.')
    if (parent?.parent_id) throw new Refused('A subtask cannot have subtasks.')
    if (rights.projectRole === null && !canManageProject(rights)) throw new Refused('You are not on this project.')
    if (!canCreateTask(rights, { assigneeId, parent: parent && { assigneeId: parent.assignee_membership_id } })) {
      throw new Refused(NOT_ALLOWED)
    }
    if (assigneeId !== null) await requireOnProject(tx, me, orgId, projectId, assigneeId)
    const status = statusId ?? (await firstStatus(tx, projectId))
    await requireStatus(tx, projectId, status)
    const id = crypto.randomUUID()
    const position = placeFor(await inStatus(tx, projectId, status), { id, before: null, after: null })!
    await tx.execute(
      `insert into tasks (id, org_id, project_id, parent_id, title, status_id, priority, due_date,
        assignee_membership_id, position, created_by_membership_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ...[id, orgId, projectId, parentId, checked, status, check(prioritySchema, priority)],
        ...[dueDate === null ? null : check(dueDateSchema, dueDate), assigneeId, position, me.membershipId],
      ],
    )
    return { id, changed: true }
  })

async function firstStatus(tx: Transaction, projectId: string) {
  const rows = await tx.getAll<Placed>(
    "select id, position from project_statuses where project_id = ? and category = 'not_started'",
    [projectId],
  )
  const [first] = rows.sort(byPosition)
  if (!first) throw new Refused('This project is not on this device yet. Try again when it has synced.')
  return first.id
}

export type TaskPatch = {
  title?: string
  statusId?: string
  priority?: Priority
  dueDate?: string | null
  assigneeId?: string | null
}

/** To put it in a certain place of another status, use `moveTask`. */
export const updateTask = (actor: Actor, { id, ...patch }: { id: string } & TaskPatch): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { statusId, assigneeId, title, priority, dueDate } = patch
    const access = await liveTask(tx, me, actor.orgId, id)
    if (statusId !== undefined) await requireStatus(tx, access.task.project_id, statusId)
    return write(tx, me, actor.orgId, access, {
      ...(title === undefined ? {} : { title: check(taskTitleSchema, title, 'title') }),
      ...(statusId === undefined ? {} : { status_id: statusId }),
      ...(priority === undefined ? {} : { priority: check(prioritySchema, priority) }),
      ...(dueDate === undefined ? {} : { due_date: dueDate === null ? null : check(dueDateSchema, dueDate) }),
      ...(assigneeId === undefined ? {} : { assignee_membership_id: assigneeId }),
    })
  })

/** Checks the rights to what is different, and writes that. */
async function write(
  tx: Transaction,
  me: Me,
  orgId: string,
  { task, actor, facts, rights }: Awaited<ReturnType<typeof taskAccess>>,
  values: Record<string, string | null>,
) {
  const before = await tx.get<Record<string, string | null>>('select * from tasks where id = ?', [task.id])
  const changes = Object.fromEntries(Object.entries(values).filter(([name, value]) => value !== before[name]))
  const { assignee_membership_id: assignee, ...others } = changes

  let may: TaskRights = rights
  // The server looks at each operation by itself, so one that needs the task to be theirs comes after.
  let first = false
  if (assignee !== undefined) {
    const pickedUp = rights.pickUp && assignee === me.membershipId
    if (!rights.assign && !pickedUp) throw new Refused(NOT_ALLOWED)
    if (assignee !== null) await requireOnProject(tx, me, orgId, task.project_id, assignee)
    if (!rights.editAll && pickedUp) {
      first = true
      may = taskRights(actor, { ...facts, assigneeId: assignee })
    }
  }
  const { title, ...rest } = others
  if (title !== undefined && !may.editText) throw new Refused(NOT_ALLOWED)
  if (Object.keys(rest).length > 0 && !may.editAll) throw new Refused(NOT_ALLOWED)
  if (first) {
    await update(tx, 'tasks', task.id, { assignee_membership_id: assignee! })
    await update(tx, 'tasks', task.id, others)
  } else {
    await update(tx, 'tasks', task.id, changes)
  }
  return { id: task.id, changed: Object.keys(changes).length > 0 }
}

/** Takes a task that nobody has. */
export const pickUpTask = (actor: Actor, { id }: { id: string }): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const access = await liveTask(tx, me, actor.orgId, id)
    const { assigneeId } = access.facts
    if (assigneeId !== null && assigneeId !== me.membershipId) throw new Refused('Somebody else has this task already.')
    return write(tx, me, actor.orgId, access, { assignee_membership_id: me.membershipId })
  })

/**
 * Between two others of that status: right after `before`, or right before `after` when there is none.
 * Last with neither.
 */
export const moveTask = (
  actor: Actor,
  { id, statusId, before, after }: { id: string; statusId: string; before: string | null; after: string | null },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const access = await liveTask(tx, me, actor.orgId, id)
    const { project_id: projectId } = access.task
    await requireStatus(tx, projectId, statusId)
    const position = placeFor(await inStatus(tx, projectId, statusId), { id, before, after })
    return write(tx, me, actor.orgId, access, { status_id: statusId, ...(position === null ? {} : { position }) })
  })

/** To the bin, with its subtasks. A manager can restore it for 30 days. */
export const binTask = (actor: Actor, { id }: { id: string }): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { task, rights, facts, actor: person } = await taskAccess(tx, me, actor.orgId, id)
    if (task.deleted_at) return { id, changed: false }
    if (!rights.delete) {
      const alone = taskRights(person, { ...facts, touched: false }).delete
      throw new Refused(alone ? 'Others have added to this task, so only a manager can delete it.' : NOT_ALLOWED)
    }
    // The server takes the subtasks along with the parent. They are named only so that they leave
    // this device's lists at once.
    await setDeleted(tx, [id, ...(await subtasks(tx, id, null))], new Date().toISOString())
    return { id, changed: true }
  })

/** With the subtasks that were deleted along with it. */
export const restoreTask = (actor: Actor, { id }: { id: string }): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { task, parent, actor: person } = await taskAccess(tx, me, actor.orgId, id)
    if (!canManageProject(person)) throw new Refused(NOT_ALLOWED)
    if (!task.deleted_at) return { id, changed: false }
    if (parent?.deleted_at) throw new Refused('The task it belongs to is in the bin too. Restore that one first.')
    // The parent first: the server refuses a subtask while its parent is in the bin.
    await setDeleted(tx, [id, ...(await subtasks(tx, id, task.deleted_at))], null)
    return { id, changed: true }
  })

const subtasks = async (tx: Transaction, id: string, deletedAt: string | null) =>
  (
    await tx.getAll<{ id: string }>('select id from tasks where parent_id = ? and deleted_at is ? order by id', [
      id,
      deletedAt,
    ])
  ).map((row) => row.id)

async function setDeleted(tx: Transaction, ids: string[], at: string | null) {
  for (const id of ids) await tx.execute('update tasks set deleted_at = ? where id = ?', [at, id])
}

// Labels ------------------------------------------------------------------------------

/** UUIDv5 of https://graphbrain.app/task_labels. It must never change. */
const NAMESPACE = '0d6449aa711d5c0e914b40798714b23a'

/**
 * The id of the row that puts a label on a task: the same on every device, so that adding it twice is one
 * row, and taking it off finds that row. A UUID version 5.
 */
export async function linkId(taskId: string, labelId: string): Promise<string> {
  const text = new TextEncoder().encode(`${taskId}:${labelId}`)
  const bytes = new Uint8Array(16 + text.length)
  bytes.set(NAMESPACE.match(/../g)!.map((pair) => parseInt(pair, 16)))
  bytes.set(text, 16)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)).slice(0, 16)
  hash[6] = (hash[6]! & 0x0f) | 0x50
  hash[8] = (hash[8]! & 0x3f) | 0x80
  const hex = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

/** Exactly these. */
export const setTaskLabels = (
  actor: Actor,
  { id, labelIds }: { id: string; labelIds: string[] },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { task, rights } = await liveTask(tx, me, actor.orgId, id)
    const now = await tx.getAll<{ id: string; label_id: string }>(
      'select id, label_id from task_labels where task_id = ?',
      [id],
    )
    const remove = now.filter((row) => !labelIds.includes(row.label_id))
    const add = [...new Set(labelIds)].filter((label) => !now.some((row) => row.label_id === label))
    if (remove.length + add.length === 0) return { id, changed: false }
    if (!rights.editAll) throw new Refused(NOT_ALLOWED)
    for (const row of remove) await tx.execute('delete from task_labels where id = ?', [row.id])
    for (const label of add) {
      const found = await tx.getOptional('select id from project_labels where id = ? and project_id = ?', [
        label,
        task.project_id,
      ])
      if (!found) throw new Refused('This label no longer exists.')
      await tx.execute('insert into task_labels (id, org_id, project_id, task_id, label_id) values (?, ?, ?, ?, ?)', [
        ...[await linkId(id, label), actor.orgId, task.project_id, id, label],
      ])
    }
    return { id, changed: true }
  })
