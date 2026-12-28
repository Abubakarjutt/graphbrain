import { Button, EmptyState, Icon, ListHints, Popover, useToast } from '@graphbrain/ui'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { plural, useCompany } from '../../lib/company'
import { savedText } from '../../lib/draft'
import { useOffline } from '../../lib/online'
import { projectPath, toProject, useProject } from '../../lib/projects'
import { useArrowsInto, useShortcuts } from '../../lib/shortcuts'
import { NO_FILTERS } from '../../lib/tasks'
import { isMac } from '../ShortcutsDialog'
import { Board } from './Board'
import { NewTaskDialog, projectsForTasks } from './NewTaskDialog'
import { menuPlace, taskAround } from './presses'
import { FilterChips, FilterChoices } from './TaskFilter'
import { TaskList } from './TaskList'
import { useTaskMenu, type MenuKind } from './TaskMenu'
import type { ProjectViewState } from './useProjectView'

const focusFilter = () => document.querySelector<HTMLElement>('.filter-button button')?.focus()

/** In the heading, beside the name. */
export function ViewTabs({ view }: { view: ProjectViewState }) {
  return (
    <div className="tabs view-tabs" role="group" aria-label="Show as">
      {(['board', 'list'] as const).map((kind) => (
        <button key={kind} type="button" className="tab" aria-pressed={view.kind === kind} onClick={() => view.setKind(kind)}>
          <Icon name={kind} />
          {kind === 'board' ? 'Board' : 'List'}
        </button>
      ))}
    </div>
  )
}

/** In the heading, at its end: Filter and New task. */
export function TaskButtons({ view }: { view: ProjectViewState }) {
  const anchor = useRef<HTMLDivElement>(null)
  return (
    <>
      <div ref={anchor} className="filter-button">
        <Button
          icon="filter"
          tip="Filter tasks (F)"
          active={view.on > 0}
          aria-label={view.on ? `Filter, ${view.on} on` : 'Filter'}
          aria-haspopup="dialog"
          aria-expanded={view.filtering}
          onClick={() => view.setFiltering(!view.filtering)}
        >
          Filter
        </Button>
      </div>
      <Popover
        open={view.filtering}
        anchor={anchor}
        alignEnd
        label="Filter tasks"
        className="filter"
        returnFocus={focusFilter}
        onClose={() => view.setFiltering(false)}
      >
        <FilterChoices
          view={view}
          onDone={() => {
            focusFilter()
            view.setFiltering(false)
          }}
        />
      </Popover>
      <NewTaskButton view={view} />
    </>
  )
}

const NewTaskButton = ({ view }: { view: ProjectViewState }) => (
  <Button
    variant="primary"
    icon="plus"
    aria-label="New task"
    tip="New task (C)"
    unavailable={view.addingNeeds}
    onClick={() => view.setCreating(true)}
  >
    New task
  </Button>
)

/** The tasks of the project, on the board or in the list, and everything that opens over them. */
export function ProjectView({ view }: { view: ProjectViewState }) {
  const { project, projects } = useProject()
  const company = useCompany()
  const offline = useOffline()
  const navigate = useNavigate()
  const toast = useToast()
  const page = useRef<HTMLDivElement>(null)
  const { open: openMenu, menu } = useTaskMenu({ find: view.find, returnFocus: view.focus })
  const { ready, on, addingNeeds } = view

  /** For the task that has focus, or else the one that is open. */
  const forTask = (kind: MenuKind) => () => {
    const id = taskAround(document.activeElement)?.id ?? view.openId
    const at = id && menuPlace(page.current, id, kind)
    if (id && at) openMenu(kind, id, at)
  }
  useShortcuts({
    c: addingNeeds ? undefined : () => view.setCreating(true),
    f: () => view.setFiltering(true),
    a: forTask('assign'),
    s: forTask('status'),
    p: forTask('priority'),
  })
  useArrowsInto(() => view.focus())
  const { openId } = view
  const { list } = view
  useEffect(() => {
    if (openId && document.activeElement === document.body) list.current?.focus(openId)
  }, [openId, list])

  if (!ready) {
    return (
      <div className="getting" role="status">
        Getting the tasks…
      </div>
    )
  }
  const { columns, tasks } = ready
  const all = tasks.top.length
  const shown = columns.reduce((n, column) => n + column.tasks.length, 0)
  const clear = () => {
    view.filter(NO_FILTERS)
    focusFilter()
  }
  const onAdded = (statusId: string) => {
    const added = { statusId, assigneeId: null, priority: 'none', dueDate: null, labels: '[]' } as const
    if (view.test?.(added) === false) toast('Added, but the filters hide it', { label: 'Clear filters', run: () => view.filter(NO_FILTERS) })
  }
  const Tasks = view.kind === 'list' ? TaskList : Board
  return (
    <>
      <FilterChips view={view} focusFilter={focusFilter} />
      <div ref={page} className="tasks">
        {all === 0 && view.adding === null ? (
          <EmptyState title="No tasks yet" action={!addingNeeds && <NewTaskButton view={view} />}>
            {!addingNeeds && 'Write down the first thing that has to happen. Everybody on the project sees it.'}
          </EmptyState>
        ) : on > 0 && shown === 0 && view.adding === null ? (
          <EmptyState title="No task matches these filters" action={<Button onClick={clear}>Clear filters</Button>}>
            Remove a filter to see more.
          </EmptyState>
        ) : (
          <Tasks view={view} ready={ready} onMenu={openMenu} onAdded={onAdded} />
        )}
      </div>
      {all > 0 && (
        <ListHints hints={view.kind === 'list' ? LIST_HINTS : boardHints()}>
          {on > 0 ? `${shown} of ${plural(all, 'task')}` : plural(all, 'task')}
        </ListHints>
      )}
      {menu}
      {view.creating && (
        <NewTaskDialog
          projects={projectsForTasks(projects, project.id)}
          projectId={project.id}
          onClose={() => view.setCreating(false)}
          onCreated={(id, where) => {
            toast(savedText(1, offline))
            if (where.id === project.id) view.open(id)
            else void navigate(projectPath(company, where, `/${id}`), { state: toProject(where) })
          }}
        />
      )}
    </>
  )
}

const LIST_HINTS: [string, string][] = [
  ['↑ ↓', 'Move'],
  ['→', 'Show subtasks'],
  ['↩', 'Open'],
  ['A', 'Assign'],
  ['S', 'Status'],
  ['P', 'Priority'],
]
const boardHints = (): [string, string][] => [
  ['↑ ↓ ← →', 'Move'],
  ['↩', 'Open'],
  [`${isMac() ? '⌥' : 'Alt'} ← →`, 'Move the card'],
  ['A', 'Assign'],
  ['S', 'Status'],
  ['P', 'Priority'],
]
