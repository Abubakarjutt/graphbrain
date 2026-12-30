import { Button, EmptyState, ListHints, useRovingItems, useToast } from '@graphbrain/ui'
import { useMemo, useRef, useState } from 'react'
import { useHref, useNavigate } from 'react-router'
import { NewTaskDialog, projectsForTasks } from '../components/project/NewTaskDialog'
import { menuPlace, onPress, taskAround } from '../components/project/presses'
import { TaskRow } from '../components/project/TaskItem'
import { useTaskChange, useTaskMenu, type MenuKind, type MenuTask } from '../components/project/TaskMenu'
import { Page } from '../components/Shell'
import { companyPath, plural, useCompany } from '../lib/company'
import { dayName } from '../lib/days'
import { useDirectory } from '../lib/directory'
import { savedText } from '../lib/draft'
import { useOffline } from '../lib/online'
import { openInfo, partOf, projectPath, toProject, useProjects } from '../lib/projects'
import { useArrowsInto, useShortcuts } from '../lib/shortcuts'
import {
  DUE_GROUPS,
  dueGroup,
  rightsTo,
  taskName,
  useAllStatuses,
  useMyTasks,
  useToday,
  whyNot,
  type MyTask,
} from '../lib/tasks'

/** `/my-tasks`: what is assigned to me in all projects, by when it is due. */
export function MyTasks() {
  const company = useCompany()
  const tasks = useMyTasks()
  const projects = useProjects()
  const statuses = useAllStatuses()
  const directory = useDirectory()
  const today = useToday()
  const offline = useOffline()
  const toast = useToast()
  const navigate = useNavigate()
  const base = useHref(companyPath(company))
  const change = useTaskChange()
  const [creating, setCreating] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const byId = useMemo(() => new Map(tasks?.map((task) => [task.id, task])), [tasks])
  const ids = useMemo(() => [...byId.keys()], [byId])
  const refused = useMemo(
    () => new Set(directory?.refusals.flatMap(({ changes }) => changes.flatMap(({ aboutId }) => aboutId ?? []))),
    [directory?.refusals],
  )
  /** The assignee of every task here: the viewer themself. */
  const viewer = useMemo(() => ({ name: company.fullName, photo: company.photo }), [company.fullName, company.photo])

  const open = (id: string) => {
    const task = byId.get(id)
    if (task) void navigate(projectPath(company, { key: task.projectKey }, `/${id}`), { state: toProject({ id: task.projectId }) })
  }
  const roving = useRovingItems<HTMLDivElement>(ids, { openId: null, onOpen: open }, scroller, scroller)

  const find = (id: string): MenuTask | undefined => {
    const task = byId.get(id)
    const project = projects?.find((one) => one.id === task?.projectId)
    if (!task || !project || !projects) return undefined
    return {
      ...{ task, people: [], me: company.membershipId, statuses: statuses?.get(task.projectId) ?? [] },
      name: taskName(task, task.projectKey),
      rights: rightsTo(task, undefined, openInfo(company, project, projects).rights, false),
      why: () => whyNot(task, { archived: false, me: company.membershipId, nameOf: () => company.fullName }),
    }
  }
  const { open: openMenu, menu } = useTaskMenu({
    find,
    returnFocus: (id) => roving.focusItem(id),
    onStatus: ({ task, name }, status) => {
      if (status.category !== 'finished') return
      toast(`${name} is now ${status.name}`, {
        label: 'Undo',
        run: () => void change({ id: task.id, statusId: task.statusId }, `${name} is back`),
      })
    },
  })

  const forTask = (kind: MenuKind) => () => {
    const id = taskAround(document.activeElement)?.id
    const at = id && menuPlace(scroller.current, id, kind)
    if (id && at) openMenu(kind, id, at)
  }
  const mine = projectsForTasks(projects)
  const mayAdd = mine.length > 0
  useShortcuts({
    c: mayAdd ? () => setCreating(true) : undefined,
    s: forTask('status'),
    p: forTask('priority'),
  })
  useArrowsInto(() => roving.focusItem())

  const newTask = (
    <Button
      variant="primary"
      icon="plus"
      tip="New task (C)"
      unavailable={mayAdd ? undefined : 'You are not on a project yet.'}
      onClick={() => setCreating(true)}
    >
      New task
    </Button>
  )
  const groups = Object.entries(DUE_GROUPS).flatMap(([group, title]) => {
    const some = tasks?.filter((task) => dueGroup(task.dueDate, today) === group) ?? []
    return some.length ? [{ group, title, some }] : []
  })

  return (
    <Page
      title="My tasks"
      actions={
        <>
          <span className="faint my-day">{dayName(today)}</span>
          <div className="grow" />
          {newTask}
        </>
      }
    >
      {!tasks || !statuses || !projects ? (
        <div className="getting" role="status">
          Getting your tasks…
        </div>
      ) : tasks.length === 0 ? (
        <EmptyState title="Nothing is assigned to you">
          Tasks that you pick up, or that somebody gives you, are listed here by when they are due.
        </EmptyState>
      ) : (
        <>
          <div
            ref={scroller}
            className="rows rows-mine"
            tabIndex={-1}
            {...roving.props}
            onClick={(e) => onPress(e, { onOpen: open, onMenu: openMenu })}
            onKeyDown={(e) => {
              if (roving.handleKey(e)) e.preventDefault()
            }}
          >
            {roving.watcher}
            {groups.map(({ group, title, some }) => (
              <section key={group} className={`group group-${group}`} aria-labelledby={`due-${group}`}>
                <div className="group-head">
                  <h2 id={`due-${group}`}>{title}</h2>
                  <span className="faint">{some.length}</span>
                </div>
                <ol>{some.map((task) => row(task))}</ol>
              </section>
            ))}
          </div>
          <ListHints hints={HINTS}>{plural(tasks.length, 'task')}</ListHints>
        </>
      )}
      {menu}
      {creating && (
        <NewTaskDialog
          projects={mine}
          forMe
          onClose={() => setCreating(false)}
          onCreated={(id, project) =>
            toast(savedText(1, offline), {
              label: 'Open',
              run: () => void navigate(projectPath(company, project, `/${id}`), { state: toProject(project) }),
            })
          }
        />
      )}
    </Page>
  )

  function row(task: MyTask) {
    const all = statuses?.get(task.projectId) ?? []
    const status = all.find(({ id }) => id === task.statusId)
    return (
      status && (
        <TaskRow
          key={task.id}
          {...{ task, status, today, projectKey: task.projectKey, mine: task, strand: '', open: false }}
          part={partOf(all, status.id)}
          href={`${base}/p/${encodeURIComponent(task.projectKey)}/${task.id}`}
          assignee={viewer}
          refused={refused.has(task.id)}
          current={roving.current === task.id}
        />
      )
    )
  }
}

const HINTS: [string, string][] = [
  ['↑ ↓', 'Move'],
  ['↩', 'Open'],
  ['S', 'Status'],
  ['P', 'Priority'],
]
