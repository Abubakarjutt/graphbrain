import { describe, expect, it } from 'vitest'
import {
  canAttachFile,
  canCreateProject,
  canCreateTask,
  canDeleteComment,
  canDeleteProject,
  canManageProject,
  canRemoveAttachment,
  canSeeProject,
  taskRights,
  type Actor,
  type TaskFacts,
  type TaskRights,
} from './index'

const ME = 'me'
const OTHER = 'other'

const actor = (over: Partial<Actor> = {}): Actor => ({
  orgRole: 'member',
  canManageProjects: false,
  projectRole: 'member',
  membershipId: ME,
  ...over,
})

const admin = actor({ orgRole: 'admin', projectRole: null })
const manager = actor({ canManageProjects: true, projectRole: 'manager' })
const member = actor()
const guest = actor({ orgRole: 'guest' })
const outsider = actor({ projectRole: null })
const permittedOutsider = actor({ canManageProjects: true, projectRole: null })

// Columns of the table in spec section 4. "Not in the project" is two people,
// because one of its cells depends on the permission.
const columns = [admin, manager, member, guest, outsider, permittedOutsider]
type Row = [boolean, boolean, boolean, boolean, boolean, boolean]

const theirs: TaskFacts = {
  assigneeId: OTHER,
  createdById: OTHER,
  parentAssigneeId: null,
  isSubtask: false,
  touched: true,
}
const mineUntouched: TaskFacts = { ...theirs, assigneeId: null, createdById: ME, touched: false }

const rows: [string, (a: Actor) => boolean, Row][] = [
  ['see the project', canSeeProject, [true, true, true, true, false, false]],
  ['create a project', canCreateProject, [true, true, false, false, false, true]],
  ['change settings, members, statuses, labels', canManageProject, [true, true, false, false, false, false]],
  ['archive and restore a project', canManageProject, [true, true, false, false, false, false]],
  ['delete a project permanently', canDeleteProject, [true, false, false, false, false, false]],
  ['create an unassigned task', (a) => canCreateTask(a, { assigneeId: null, parent: null }), [true, true, true, true, false, false]],
  ['create a task for themselves', (a) => canCreateTask(a, { assigneeId: ME, parent: null }), [true, true, true, true, false, false]],
  ['create a task for another', (a) => canCreateTask(a, { assigneeId: OTHER, parent: null }), [true, true, false, false, false, false]],
  ['change any task', (a) => taskRights(a, theirs).editAll, [true, true, false, false, false, false]],
  ['assign anyone', (a) => taskRights(a, theirs).assign, [true, true, false, false, false, false]],
  ['comment and mention', canSeeProject, [true, true, true, true, false, false]],
  ['delete any comment', (a) => canDeleteComment(a, OTHER), [true, true, false, false, false, false]],
  ['delete an own comment', (a) => canDeleteComment(a, ME), [true, true, true, true, false, false]],
  ['attach a file', canAttachFile, [true, true, true, true, false, false]],
  ['remove any file', (a) => canRemoveAttachment(a, OTHER), [true, true, false, false, false, false]],
  ['remove an own file', (a) => canRemoveAttachment(a, ME), [true, true, true, true, false, false]],
  ['delete any task', (a) => taskRights(a, theirs).delete, [true, true, false, false, false, false]],
  ['delete an own untouched task', (a) => taskRights(a, mineUntouched).delete, [true, true, true, true, false, false]],
  ['restore from the bin', canManageProject, [true, true, false, false, false, false]],
]

describe('the table of who can do what', () => {
  it.each(rows)('%s', (_, may, expected) => {
    expect(columns.map(may)).toEqual(expected)
  })
})

describe('canCreateProject', () => {
  it('is never for a guest', () => {
    expect(canCreateProject({ orgRole: 'guest', canManageProjects: true })).toBe(false)
  })

  it.each(['hr', 'finance', 'member'] as const)('gives %s nothing extra', (orgRole) => {
    expect(canCreateProject({ orgRole, canManageProjects: false })).toBe(false)
    expect(canCreateProject({ orgRole, canManageProjects: true })).toBe(true)
  })
})

const none: TaskRights = {
  editAll: false,
  editText: false,
  assign: false,
  pickUp: false,
  addSubtask: false,
  delete: false,
}

const task = (over: Partial<TaskFacts> = {}): TaskFacts => ({ ...theirs, ...over })

describe('taskRights of a manager or an admin', () => {
  const all: TaskRights = {
    editAll: true,
    editText: true,
    assign: true,
    pickUp: true,
    addSubtask: true,
    delete: true,
  }

  it.each([admin, manager])('is everything', (a) => {
    expect(taskRights(a, task({ assigneeId: null }))).toEqual(all)
    expect(taskRights(a, task())).toEqual({ ...all, pickUp: false })
  })

  // Subtasks go one level deep.
  it.each([admin, manager])('never includes a subtask under a subtask', (a) => {
    const subtask = task({ isSubtask: true, parentAssigneeId: ME, assigneeId: null })
    expect(taskRights(a, subtask)).toEqual({ ...all, addSubtask: false })
  })

  it('needs the permission as well as the role', () => {
    const unpermitted = actor({ projectRole: 'manager' })
    expect(canManageProject(unpermitted)).toBe(false)
    expect(canSeeProject(unpermitted)).toBe(true)
    expect(taskRights(unpermitted, task())).toEqual(none)
    expect(canCreateTask(unpermitted, { assigneeId: OTHER, parent: null })).toBe(false)
    expect(canDeleteComment(unpermitted, OTHER)).toBe(false)
    expect(canRemoveAttachment(unpermitted, OTHER)).toBe(false)
  })
})

describe('a guest with the manager role and the permission', () => {
  const guestManager = actor({ orgRole: 'guest', canManageProjects: true, projectRole: 'manager' })

  it('manages nothing', () => {
    expect(canManageProject(guestManager)).toBe(false)
    expect(canCreateProject(guestManager)).toBe(false)
    expect(canDeleteComment(guestManager, OTHER)).toBe(false)
    expect(canRemoveAttachment(guestManager, OTHER)).toBe(false)
    expect(canCreateTask(guestManager, { assigneeId: OTHER, parent: null })).toBe(false)
    expect(taskRights(guestManager, task())).toEqual(none)
  })

  it('still acts as a member', () => {
    expect(canSeeProject(guestManager)).toBe(true)
    expect(canAttachFile(guestManager)).toBe(true)
    expect(canDeleteComment(guestManager, ME)).toBe(true)
    expect(canRemoveAttachment(guestManager, ME)).toBe(true)
    expect(canCreateTask(guestManager, { assigneeId: ME, parent: null })).toBe(true)
    for (const facts of [task({ assigneeId: ME }), task({ assigneeId: null })]) {
      expect(taskRights(guestManager, facts)).toEqual(taskRights(guest, facts))
    }
  })
})

describe.each([
  ['member', member],
  ['guest member', guest],
])('taskRights of a %s', (_, a) => {
  const rights = (over: Partial<TaskFacts>) => taskRights(a, task(over))

  it('is nothing on another person\u2019s task', () => {
    expect(rights({})).toEqual(none)
  })

  it('lets them change and break down a task assigned to them, but not reassign it', () => {
    expect(rights({ assigneeId: ME })).toEqual({
      ...none,
      editAll: true,
      editText: true,
      addSubtask: true,
    })
  })

  it('lets them pick up an unassigned task', () => {
    expect(rights({ assigneeId: null })).toEqual({ ...none, pickUp: true })
  })

  it('lets them edit and reassign the subtasks of their task', () => {
    const subtask = { isSubtask: true, parentAssigneeId: ME }
    expect(rights(subtask)).toEqual({ ...none, editAll: true, editText: true, assign: true })
  })

  it('lets the assignee of a subtask change it, without reassigning or breaking it down', () => {
    expect(rights({ assigneeId: ME, isSubtask: true, parentAssigneeId: OTHER })).toEqual({
      ...none,
      editAll: true,
      editText: true,
    })
  })

  it('takes nothing from a parent\u2019s assignee on a task that is not a subtask', () => {
    expect(rights({ parentAssigneeId: ME })).toEqual(none)
  })

  it('lets them edit the text of a task they created only while it is unassigned', () => {
    const created = { createdById: ME }
    expect(rights({ ...created, assigneeId: null })).toEqual({
      ...none,
      editText: true,
      pickUp: true,
    })
    expect(rights(created)).toEqual(none)
  })

  it('lets them delete a task they created while it is untouched', () => {
    const created = { createdById: ME, touched: false }
    expect(rights({ ...created, assigneeId: null }).delete).toBe(true)
    expect(rights({ ...created, assigneeId: ME }).delete).toBe(true)
    expect(rights({ ...created, assigneeId: OTHER }).delete).toBe(false)
    expect(rights({ ...created, assigneeId: null, touched: true }).delete).toBe(false)
    expect(rights({ assigneeId: null, touched: false }).delete).toBe(false)
  })
})

it('gives a person not on the project no rights, even on a task that names them', () => {
  const named = task({ assigneeId: ME, createdById: ME, parentAssigneeId: ME, touched: false })
  expect(taskRights(outsider, named)).toEqual(none)
  expect(taskRights(outsider, { ...named, assigneeId: null })).toEqual(none)
  expect(taskRights(outsider, { ...named, isSubtask: true })).toEqual(none)
})

describe('canCreateTask under a parent', () => {
  it.each([member, guest])('lets a member give a subtask of their task to anyone', (a) => {
    for (const assigneeId of [null, ME, OTHER]) {
      expect(canCreateTask(a, { assigneeId, parent: { assigneeId: ME } })).toBe(true)
    }
  })

  it('refuses a member a subtask under a task that is not theirs', () => {
    for (const parent of [{ assigneeId: OTHER }, { assigneeId: null }]) {
      for (const assigneeId of [null, ME, OTHER]) {
        expect(canCreateTask(member, { assigneeId, parent })).toBe(false)
      }
    }
  })

  it('lets managers and admins add one anywhere, and nobody outside', () => {
    const subtask = { assigneeId: OTHER, parent: { assigneeId: OTHER } }
    expect(canCreateTask(manager, subtask)).toBe(true)
    expect(canCreateTask(admin, subtask)).toBe(true)
    expect(canCreateTask(outsider, { assigneeId: ME, parent: { assigneeId: ME } })).toBe(false)
  })
})
