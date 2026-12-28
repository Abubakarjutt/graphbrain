import { canCreateTask } from '@graphbrain/domain'
import { announce, useToast, type SidePanelHandle } from '@graphbrain/ui'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useHref, useNavigate, useParams } from 'react-router'
import { moveTask } from '../../data/tasks'
import { plural, useCompany } from '../../lib/company'
import { NOT_SHOWN, useActor, useDirectory } from '../../lib/directory'
import { toProject, useLabels, useProject, useProjectPeople, useStatuses } from '../../lib/projects'
import { taskView, useSetting } from '../../lib/settings'
import {
  columnsOf,
  filterCount,
  matches,
  NO_FILTERS,
  rightsTo,
  shownIn,
  taskName,
  useProjectTasks,
  useToday,
  whyNot,
  type Filterable,
  type Filters,
  type Move,
} from '../../lib/tasks'
import type { MenuTask } from './TaskMenu'

export type ListHandle = { focus: (id?: string) => void }

/**
 * What the page of a project shows of its tasks, and what can be done with them: for the board, the
 * list, the buttons in the heading and the panel of a task.
 */
export function useProjectView() {
  const { project, rights, archived, path } = useProject()
  const { membershipId: me } = useCompany()
  const actor = useActor()
  const directory = useDirectory()
  const statuses = useStatuses(project.id)
  const labels = useLabels(project.id)
  const people = useProjectPeople(project.id, directory)
  const tasks = useProjectTasks(project.id)
  const today = useToday()
  const toast = useToast()
  const navigate = useNavigate()
  const { taskId } = useParams()
  const kind = useSetting(taskView) === 'list' ? 'list' : 'board'
  const [chosen, setFilters] = useState<Filters>(NO_FILTERS)
  /** The status in which titles are being typed. */
  const [adding, setAdding] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [filtering, setFiltering] = useState(false)
  const list = useRef<ListHandle>(null)
  const panel = useRef<SidePanelHandle>(null)
  const { move, moveTo } = useMoving(tasks)

  // A status or label that somebody deleted no longer hides anything.
  const filters = useMemo(() => {
    const still = (ids: ReadonlySet<string>, rows: readonly { id: string }[] | undefined) =>
      ids.size === 0 || !rows ? ids : new Set(rows.filter(({ id }) => ids.has(id)).map(({ id }) => id))
    return { ...chosen, status: still(chosen.status, statuses), label: still(chosen.label, labels) }
  }, [chosen, statuses, labels])
  const on = filterCount(filters)
  const finished = useMemo(
    () => new Set(statuses?.filter(({ category }) => category === 'finished').map(({ id }) => id)),
    [statuses],
  )
  const test = useMemo(
    () => (on === 0 ? null : (task: Filterable) => matches(task, filters, { today, finished: finished.has(task.statusId) })),
    [on, filters, today, finished],
  )
  const shown = useMemo(() => tasks && shownIn(tasks, test), [tasks, test])
  const columns = useMemo(() => shown && statuses && columnsOf(statuses, shown, move), [shown, statuses, move])

  const openTask = taskId === undefined ? undefined : tasks?.byId.get(taskId)
  // One that is opened from elsewhere, or was just made, is shown whatever the filters say.
  const [lastOpen, setLastOpen] = useState<string | null>(null)
  if (tasks && (openTask?.id ?? null) !== lastOpen) {
    setLastOpen(openTask?.id ?? null)
    if (openTask && !shown?.some(({ id }) => id === openTask.id || id === openTask.parentId)) setFilters(NO_FILTERS)
  }

  const open = useCallback(
    (id: string) => {
      if (id !== taskId) void navigate(path(`/${id}`), { replace: taskId !== undefined, state: toProject(project) })
    },
    [navigate, path, project, taskId],
  )
  const close = () => {
    if (taskId !== undefined) void navigate(path(), { state: toProject(project) })
  }
  const filter = (next: Filters) => {
    setFilters(next)
    if (!tasks) return
    const now = shownIn(tasks, filterCount(next) === 0 ? null : (task) => matches(task, next, { today, finished: finished.has(task.statusId) }))
    announce(plural(now.length, 'task'))
  }

  const nameOf = (id: string) => directory?.person.get(id)?.name
  const find = (id: string): MenuTask | undefined => {
    const task = tasks?.byId.get(id)
    if (!task || !statuses || !people) return undefined
    const parent = task.parentId === null ? undefined : tasks?.byId.get(task.parentId)
    return {
      ...{ task, statuses, people, me, name: taskName(task, project.key) },
      rights: rightsTo(task, parent, rights, archived),
      why: (assigning) => whyNot(task, { archived, me, nameOf, assigning }),
    }
  }

  const mayAdd = !archived && canCreateTask(rights, { assigneeId: null, parent: null })
  return {
    project,
    /** Undefined until everything is read. */
    ready: columns && tasks && labels && people ? { columns, tasks, labels, people } : undefined,
    kind: kind as 'board' | 'list',
    setKind: (next: 'board' | 'list') => {
      setAdding(null)
      taskView.set(next === 'list' ? 'list' : null)
    },
    today,
    base: useHref(path()),
    /** Of people who are on this device, and "Not shown to you" of others. */
    assigneeOf: useCallback(
      (id: string | null) => (id === null ? undefined : (directory?.person.get(id) ?? UNKNOWN)),
      [directory],
    ),
    refused: useMemo(
      () => new Set(directory?.refusals.flatMap(({ changes }) => changes.flatMap(({ aboutId }) => aboutId ?? []))),
      [directory?.refusals],
    ),
    filters,
    /** How many choices are on. */
    on,
    /** Null without filters. */
    test,
    filter,
    ...{ filtering, setFiltering, adding, setAdding, creating, setCreating },
    openId: openTask?.id ?? null,
    open,
    close,
    find,
    /** Why this person cannot add a task here. */
    addingNeeds: mayAdd ? undefined : archived ? 'Restore the project to add tasks.' : 'You are not on this project.',
    /** At once on the screen, and back again when it cannot be stored. */
    move: async (to: Move) => {
      const about = find(to.id)
      if (!about) return
      if (!about.rights.editAll) return toast(about.why())
      const outcome = await moveTo(to, () => moveTask(actor, to))
      if (!outcome.ok) return toast(outcome.message)
      const status = statuses?.find(({ id }) => id === to.statusId)
      if (outcome.changed) announce(`${about.name} moved ${to.statusId === about.task.statusId ? 'in' : 'to'} ${status?.name}`)
    },
    list,
    /** Give it to the panel of the task: Enter on the open task goes there. */
    panel,
    /** For the panel: focus goes back to the task in the list. */
    focus: (id?: string) => list.current?.focus(id),
  }
}
export type ProjectViewState = ReturnType<typeof useProjectView>
const UNKNOWN = { name: NOT_SHOWN, photo: null }

/** Keeps a card where it was put until the local database says the same. */
function useMoving(tasks: unknown) {
  const [move, setMove] = useState<Move | null>(null)
  /** What was read when the move was stored. The next reading has it. */
  const [stored, setStored] = useState<{ tasks: unknown } | null>(null)
  if (stored && stored.tasks !== tasks) {
    setStored(null)
    setMove(null)
  }
  const latest = useRef(tasks)
  useLayoutEffect(() => {
    latest.current = tasks
  })
  const turn = useRef(0)
  return {
    move,
    async moveTo<T extends { ok: boolean; changed?: boolean }>(to: Move, save: () => Promise<T>): Promise<T> {
      const mine = ++turn.current
      setStored(null)
      setMove(to)
      const outcome = await save()
      if (mine !== turn.current) return outcome
      if (!outcome.ok || !outcome.changed) setMove(null)
      else {
        setStored({ tasks: latest.current })
        // It may have been read before this.
        setTimeout(() => mine === turn.current && setMove(null), 400)
      }
      return outcome
    },
  }
}
