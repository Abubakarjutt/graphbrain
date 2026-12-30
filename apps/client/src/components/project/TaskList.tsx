import { Icon, IconButton, useRovingItems } from '@graphbrain/ui'
import { useImperativeHandle, useMemo, useRef, useState } from 'react'
import { partOf } from '../../lib/projects'
import type { Column, Task } from '../../lib/tasks'
import { itemOf } from './Board'
import { Flip } from './Flip'
import { StatusMark } from './Marks'
import { onPress } from './presses'
import { QuickAdd } from './QuickAdd'
import { TaskRow } from './TaskItem'
import type { MenuKind } from './TaskMenu'
import type { ProjectViewState } from './useProjectView'

/** By status, in the order of the board. Subtasks unfold below their task, whatever their own status is. */
export function TaskList({
  view,
  ready,
  onMenu,
  onAdded,
}: {
  view: ProjectViewState
  ready: NonNullable<ProjectViewState['ready']>
  onMenu: (kind: MenuKind, id: string, at: HTMLElement) => void
  onAdded: (statusId: string) => void
}) {
  const { columns, tasks } = ready
  const scroller = useRef<HTMLDivElement>(null)
  /** Statuses that are folded. */
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  /** What the person chose for the subtasks of a task. */
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map())
  const { test } = view
  // Unfolded by itself when only a subtask matches the filters, whatever was chosen before.
  const isUnfolded = (task: Task) => tasks.subtasks.has(task.id) && (Boolean(test && !test(task)) || (chosen.get(task.id) ?? false))
  const unfold = (id: string, on: boolean) => setChosen((now) => new Map(now).set(id, on))
  const fold = (id: string, on: boolean) =>
    setClosed((now) => new Set(on ? [...now, id] : [...now].filter((one) => one !== id)))

  // What is opened from elsewhere is unfolded.
  const opened = view.openId === null ? undefined : tasks.byId.get(view.openId)
  const [lastOpen, setLastOpen] = useState<string | null>(null)
  if ((opened?.id ?? null) !== lastOpen) {
    setLastOpen(opened?.id ?? null)
    if (opened) {
      if (opened.parentId !== null) unfold(opened.parentId, true)
      const top = tasks.byId.get(opened.parentId ?? '') ?? opened
      if (closed.has(top.statusId)) fold(top.statusId, false)
    }
  }

  const statuses = useMemo(() => columns.map(({ status }) => status), [columns])
  const rowsOf = ({ status, tasks: here }: Column) =>
    closed.has(status.id) ? [] : here.flatMap((task) => [task, ...(isUnfolded(task) ? tasks.subtasks.get(task.id)! : [])])
  const groups = columns.map((column) => ({ column, rows: rowsOf(column) }))
  const key = groups.flatMap(({ rows }) => rows.map(({ id }) => id)).join(' ')
  const ids = useMemo(() => (key ? key.split(' ') : []), [key])
  const roving = useRovingItems<HTMLDivElement>(
    ids,
    {
      openId: view.openId,
      onOpen: view.open,
      onEnterOpen: () => view.panel.current?.focusHeading(),
      onMove: (id) => {
        if (view.openId !== null) view.open(id)
      },
    },
    scroller,
    scroller,
  )
  useImperativeHandle(view.list, () => ({ focus: (id) => roving.focusItem(id) }))

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const task = tasks.byId.get((e.target as HTMLElement).dataset.id ?? '')
    if (!task) return
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      const right = e.key === 'ArrowRight'
      if (task.parentId !== null && !right) roving.focusItem(task.parentId)
      else if (tasks.subtasks.has(task.id) && isUnfolded(task) !== right) unfold(task.id, right)
      return
    }
    if (roving.handleKey(e)) e.preventDefault()
  }

  return (
    <div
      ref={scroller}
      className="rows"
      tabIndex={-1}
      {...roving.props}
      onClick={(e) =>
        onPress(e, {
          onOpen: view.open,
          onMenu,
          onFold: (id) => {
            const task = tasks.byId.get(id)
            if (task) unfold(id, !isUnfolded(task))
          },
        })
      }
      onKeyDown={onKeyDown}
    >
      {roving.watcher}
      <Flip container={scroller} order={columns} />
      {groups.map(({ column: { status, tasks: here }, rows }) => {
        const part = partOf(statuses, status.id)
        const headingId = `group-${status.id}`
        const shut = closed.has(status.id)
        const adding = view.adding === status.id
        return (
          <section key={status.id} className="group" aria-labelledby={headingId}>
            <div className="group-head">
              <button type="button" className="fold" aria-expanded={!shut} aria-label={status.name} onClick={() => fold(status.id, !shut)}>
                <Icon name="right" />
              </button>
              <StatusMark category={status.category} colour={status.colour} part={part} />
              <h2 id={headingId} className="ui-trunc">
                {status.name}
              </h2>
              <span className="faint">{here.length}</span>
              <IconButton
                icon="plus"
                label={`Add a task to ${status.name}`}
                unavailable={view.addingNeeds}
                data-add={status.id}
                onClick={() => {
                  fold(status.id, false)
                  view.setAdding(adding ? null : status.id)
                }}
              />
            </div>
            {!shut && (
              <ol>
                {rows.map((task, i) => {
                  const sub = task.parentId !== null && tasks.byId.has(task.parentId)
                  const own = statuses.find(({ id }) => id === task.statusId) ?? status
                  return (
                    <TaskRow
                      key={task.id}
                      {...itemOf(view, ready, task.id, own)}
                      part={own === status ? part : partOf(statuses, own.id)}
                      sub={sub ? (rows[i + 1]?.parentId === task.parentId ? 'more' : 'last') : undefined}
                      unfolded={tasks.subtasks.has(task.id) ? isUnfolded(task) : undefined}
                      open={view.openId === task.id}
                      current={roving.current === task.id}
                    />
                  )
                })}
                {adding && (
                  <QuickAdd
                    projectId={view.project.id}
                    status={status}
                    onAdded={onAdded}
                    onClose={() => {
                      view.setAdding(null)
                      scroller.current?.querySelector<HTMLElement>(`[data-add="${status.id}"]`)?.focus()
                    }}
                  />
                )}
              </ol>
            )}
          </section>
        )
      })}
    </div>
  )
}
