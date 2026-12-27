import type { Role } from './roles'

// Who may do what in a project (stage 2a spec, section 4).

export type ProjectRole = 'manager' | 'member'

export type Actor = {
  orgRole: Role
  /** The "project manager" permission, which an admin switches on. */
  canManageProjects: boolean
  /** Null when not on the project. */
  projectRole: ProjectRole | null
  membershipId: string
}

export function canCreateProject(a: Pick<Actor, 'orgRole' | 'canManageProjects'>): boolean {
  return a.orgRole === 'admin' || (a.orgRole !== 'guest' && a.canManageProjects)
}

/** Also who may comment and mention. */
export function canSeeProject(a: Actor): boolean {
  return a.orgRole === 'admin' || a.projectRole !== null
}

/**
 * Settings, members, statuses, labels, archiving, the bin and other people's
 * comments and files. A manager who has lost the permission acts as a member,
 * and so does a guest: a guest is never a project manager.
 */
export function canManageProject(a: Actor): boolean {
  if (a.orgRole === 'guest') return false
  return a.orgRole === 'admin' || (a.projectRole === 'manager' && a.canManageProjects)
}

export function canDeleteComment(a: Actor, authorId: string): boolean {
  return canManageProject(a) || (a.projectRole !== null && a.membershipId === authorId)
}

/** The most that one file can have: 50 MB. The bucket and the table allow the same. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024

/** To any task in the project. */
export function canAttachFile(a: Actor): boolean {
  return canSeeProject(a)
}

export function canRemoveAttachment(a: Actor, uploaderId: string): boolean {
  return canManageProject(a) || (a.projectRole !== null && a.membershipId === uploaderId)
}

/** Permanently. */
export function canDeleteProject(a: Pick<Actor, 'orgRole'>): boolean {
  return a.orgRole === 'admin'
}

export type TaskFacts = {
  assigneeId: string | null
  createdById: string
  parentAssigneeId: string | null
  isSubtask: boolean
  /** Somebody else has added a comment, a file or a subtask, here or on a subtask, or has a subtask. */
  touched: boolean
}

export type TaskRights = {
  /** Every field except the assignee. */
  editAll: boolean
  /** Title and description. */
  editText: boolean
  assign: boolean
  /** Assign an unassigned task to yourself. */
  pickUp: boolean
  addSubtask: boolean
  delete: boolean
}

export function taskRights(a: Actor, t: TaskFacts): TaskRights {
  const unassigned = t.assigneeId === null
  if (canManageProject(a)) {
    return {
      editAll: true,
      editText: true,
      assign: true,
      pickUp: unassigned,
      addSubtask: !t.isSubtask,
      delete: true,
    }
  }
  const on = a.projectRole !== null
  const me = a.membershipId
  const assigned = t.assigneeId === me
  const createdByMe = t.createdById === me
  const underMine = t.isSubtask && t.parentAssigneeId === me
  const editAll = on && (assigned || underMine)
  return {
    editAll,
    editText: editAll || (on && createdByMe && unassigned),
    assign: on && underMine,
    pickUp: on && unassigned,
    addSubtask: on && assigned && !t.isSubtask,
    delete: on && createdByMe && !t.touched && (unassigned || assigned),
  }
}

/** `parent` is null for a top-level task. */
export function canCreateTask(
  a: Actor,
  t: { assigneeId: string | null; parent: { assigneeId: string | null } | null },
): boolean {
  if (canManageProject(a)) return true
  if (a.projectRole === null) return false
  if (t.parent) return t.parent.assigneeId === a.membershipId
  return t.assigneeId === null || t.assigneeId === a.membershipId
}
