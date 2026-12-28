import { createContext, use } from 'react'
import type { Directory } from '../../lib/directory'
import type { Label, ProjectPerson, Status } from '../../lib/projects'
import type { MenuKind } from '../project/TaskMenu'
import type { Person } from '../../editor/mentions'
import type { TaskInfo } from './useTask'

/** What the parts of a task's panel share. */
export type OpenTaskState = TaskInfo & {
  /** "WEB-12". */
  name: string
  me: string
  directory: Directory
  statuses: readonly Status[]
  labels: readonly Label[]
  people: readonly ProjectPerson[]
  /** Who may be mentioned. */
  mentionable: Person[]
  nameOf: (id: string) => string | undefined
  /** Why nothing here can be added or changed by anybody. */
  closed: string | undefined
  /** Why it cannot be changed, or with `assigning` not be given away. */
  why: (assigning?: boolean) => string
  today: string
  now: number
  /** Another task, such as a subtask. */
  onOpen: (id: string) => void
  /** Status, priority and assignee of this task or a subtask. */
  openMenu: (kind: MenuKind, id: string, at: HTMLElement) => void
}

export const TaskContext = createContext<OpenTaskState | null>(null)
export function useOpenTask(): OpenTaskState {
  const open = use(TaskContext)
  if (!open) throw new Error('No task is open here.')
  return open
}
