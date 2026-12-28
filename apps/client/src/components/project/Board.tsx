import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { IconButton, useRovingItems, useToast } from '@graphbrain/ui'
import { Fragment, memo, useEffect, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { partOf, type Status } from '../../lib/projects'
import { slotAt, type Column, type Lane as LanePlace, type Move } from '../../lib/tasks'
import { Flip } from './Flip'
import { StatusMark } from './Marks'
import { onPress, taskAround } from './presses'
import { QuickAdd } from './QuickAdd'
import { CardContent, type ItemProps } from './TaskItem'
import type { MenuKind } from './TaskMenu'
import type { ProjectViewState } from './useProjectView'

type Slot = Omit<Move, 'id'>
type Props = {
  view: ProjectViewState
  ready: NonNullable<ProjectViewState['ready']>
  onMenu: (kind: MenuKind, id: string, at: HTMLElement) => void
  onAdded: (statusId: string) => void
}

/**
 * A column for each status. Cards are dragged with the mouse, or with a finger after a short press.
 * With the keyboard, Alt and the arrows move the card that has focus.
 */
export function Board({ view, ready, onMenu, onAdded }: Props) {
  const { columns, tasks } = ready
  const scroller = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const ids = useMemo(() => columns.flatMap((column) => column.tasks.map(({ id }) => id)), [columns])
  const statuses = useMemo(() => columns.map(({ status }) => status), [columns])
  // For an open subtask, which has no card, the one of its task.
  const opened = view.openId === null ? undefined : tasks.byId.get(view.openId)
  const openId = opened ? (ids.includes(opened.id) ? opened.id : opened.parentId) : null
  const roving = useRovingItems<HTMLDivElement>(
    ids,
    { openId, onOpen: view.open, onEnterOpen: () => view.panel.current?.focusHeading() },
    scroller,
    scroller,
  )
  useImperativeHandle(view.list, () => ({ focus: (id) => roving.focusItem(id) }))

  const [dragged, setDragged] = useState<string | null>(null)
  const slot = useSlot(scroller, dragged)
  const [dropped, setDropped] = useState<string | null>(null)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
  )

  /** With the arrows. The end of a column is the end. */
  function step(key: string) {
    const [at, index] = placeOf(columns, roving.current)
    if (at < 0) return
    let next: string | undefined
    if (key === 'ArrowUp') next = columns[at]!.tasks[index - 1]?.id
    else if (key === 'ArrowDown') next = columns[at]!.tasks[index + 1]?.id
    else {
      const by = key === 'ArrowRight' ? 1 : -1
      for (let i = at + by; columns[i] && !next; i += by) next = (columns[i].tasks[index] ?? columns[i].tasks.at(-1))?.id
    }
    if (!next) return
    roving.focusItem(next)
    if (view.openId !== null) view.open(next)
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const id = (e.target as HTMLElement).dataset.id
    if (id === undefined || e.metaKey || e.ctrlKey || e.shiftKey) return
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      if (!e.altKey) return step(e.key)
      setDropped(null)
      const to = neighbourSlot(columns, id, e.key)
      if (to) void view.move({ id, ...to })
      return
    }
    if (roving.handleKey(e)) e.preventDefault()
  }

  /** Who may not move a card is told so as soon as they try. */
  function onMouseDown(e: React.MouseEvent) {
    const about = view.find(taskAround(e.target)?.id ?? '')
    if (e.button !== 0 || !about || about.rights.editAll) return
    const [x, y] = [e.clientX, e.clientY]
    const stop = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', stop)
    }
    const onMove = (at: MouseEvent) => {
      if (Math.hypot(at.clientX - x, at.clientY - y) < 6) return
      stop()
      ignoreNextClick()
      toast(about.why())
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', stop)
  }

  const item = (id: string): ItemProps | null => {
    const task = tasks.byId.get(id)
    const status = task && (statuses.find((one) => one.id === task.statusId) ?? statuses[0])
    if (!task || !status) return null
    return { ...itemOf(view, ready, id, status), open: openId === id, current: roving.current === id }
  }
  const lifted = dragged === null ? null : item(dragged)

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      accessibility={SILENT}
      onDragStart={({ active }) => setDragged(String(active.id))}
      onDragCancel={() => {
        ignoreNextClick()
        setDragged(null)
      }}
      onDragEnd={({ active }) => {
        ignoreNextClick()
        const to = slot.latest()
        setDragged(null)
        setDropped(String(active.id))
        if (to) void view.move({ id: String(active.id), ...to })
      }}
    >
      <div
        ref={scroller}
        className="board"
        tabIndex={-1}
        {...roving.props}
        onClick={(e) => onPress(e, { onOpen: view.open, onMenu })}
        onMouseDown={onMouseDown}
        onKeyDown={onKeyDown}
      >
        {roving.watcher}
        <Flip container={scroller} order={columns} except={dropped} />
        {columns.map((column) => (
          <Lane
            key={column.status.id}
            column={column}
            part={partOf(statuses, column.status.id)}
            drop={slot.now?.statusId === column.status.id ? slot.now : null}
            item={item}
            movable={(id) => Boolean(view.find(id)?.rights.editAll)}
            view={view}
            onAdded={onAdded}
          />
        ))}
      </div>
      {createPortal(
        <DragOverlay dropAnimation={null}>
          {lifted && (
            <div className="card card-lifted" aria-hidden="true">
              <CardContent {...lifted} open={false} current={false} />
            </div>
          )}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  )
}

// The board says what happens itself, in its own words.
const nothing = () => undefined
const SILENT = {
  announcements: { onDragStart: nothing, onDragOver: nothing, onDragEnd: nothing, onDragCancel: nothing },
  screenReaderInstructions: { draggable: '' },
}

/** What a card and a row need, apart from where the person is. */
export function itemOf(
  view: Pick<ProjectViewState, 'project' | 'base' | 'assigneeOf' | 'today' | 'refused'>,
  { tasks, labels, columns }: NonNullable<ProjectViewState['ready']>,
  id: string,
  status: Status,
) {
  const task = tasks.byId.get(id)!
  const finished = (statusId: string) => columns.find((one) => one.status.id === statusId)?.status.category === 'finished'
  return {
    ...{ task, status, projectKey: view.project.key, href: `${view.base}/${id}`, today: view.today },
    assignee: view.assigneeOf(task.assigneeId),
    strand: tasks.subtasks.get(id)?.map((one) => (finished(one.statusId) ? '1' : '0')).join('') ?? '',
    labels: labelMap(labels),
    refused: view.refused.has(id),
  }
}
const maps = new WeakMap<object, ReadonlyMap<string, NonNullable<ProjectViewState['ready']>['labels'][number]>>()
/** The same map for the same labels, so that cards stay as they are. */
function labelMap(labels: NonNullable<ProjectViewState['ready']>['labels']) {
  let map = maps.get(labels)
  if (!map) maps.set(labels, (map = new Map(labels.map((label) => [label.id, label]))))
  return map
}

function placeOf(columns: readonly Column[], id: string | null): [column: number, index: number] {
  const at = columns.findIndex(({ tasks }) => tasks.some((task) => task.id === id))
  return [at, columns[at]?.tasks.findIndex((task) => task.id === id) ?? -1]
}

/** One place up or down, or the top of the column beside it. Null at an end. */
function neighbourSlot(columns: readonly Column[], id: string, key: string): Slot | null {
  const [at, index] = placeOf(columns, id)
  const here = columns[at]
  if (!here) return null
  const idAt = (i: number) => here.tasks[i]?.id ?? null
  if (key === 'ArrowUp') return index === 0 ? null : { statusId: here.status.id, before: idAt(index - 2), after: idAt(index - 1) }
  if (key === 'ArrowDown') {
    return index === here.tasks.length - 1 ? null : { statusId: here.status.id, before: idAt(index + 1), after: idAt(index + 2) }
  }
  const next = columns[at + (key === 'ArrowRight' ? 1 : -1)]
  return next ? { statusId: next.status.id, before: null, after: next.tasks[0]?.id ?? null } : null
}

/** Letting go of a card is a click on whatever is below it: a link would open. */
function ignoreNextClick() {
  const ignore = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }
  window.addEventListener('click', ignore, { capture: true, once: true })
  setTimeout(() => window.removeEventListener('click', ignore, { capture: true }), 50)
}

/** Where the dragged card would go now, from where the pointer is. */
function useSlot(container: RefObject<HTMLElement | null>, id: string | null) {
  const [now, setNow] = useState<Slot | null>(null)
  const latest = useRef<Slot | null>(null)
  useEffect(() => {
    if (id === null) return
    let [x, y] = [-1, -1]
    const look = () => {
      if (x < 0 || !container.current) return
      const next = slotAt(places(container.current), id, x, y)
      const last = latest.current
      if (last?.statusId === next?.statusId && last?.before === next?.before && last?.after === next?.after) return
      latest.current = next
      setNow(next)
    }
    const onMove = (e: MouseEvent | TouchEvent) => {
      const at = 'touches' in e ? e.touches[0] : e
      if (!at) return
      ;[x, y] = [at.clientX, at.clientY]
      look()
    }
    // The drag ends, and nothing else hears it: a panel would close.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.preventDefault()
    }
    document.addEventListener('mousemove', onMove, true)
    document.addEventListener('touchmove', onMove, true)
    document.addEventListener('scroll', look, true) // near an edge the board scrolls by itself
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousemove', onMove, true)
      document.removeEventListener('touchmove', onMove, true)
      document.removeEventListener('scroll', look, true)
      document.removeEventListener('keydown', onKeyDown, true)
      latest.current = null
      setNow(null)
    }
  }, [container, id])
  return { now, latest: () => latest.current }
}

function places(board: HTMLElement): LanePlace[] {
  return [...board.querySelectorAll<HTMLElement>('[data-lane]')].map((lane) => {
    const { left, right } = lane.getBoundingClientRect()
    const cards = [...lane.querySelectorAll<HTMLElement>('[data-card]')].map((card) => {
      const { top, bottom } = card.getBoundingClientRect()
      return { id: card.dataset.card!, top, bottom }
    })
    return { id: lane.dataset.lane!, left, right, cards }
  })
}

const Drop = () => <li className="drop" aria-hidden="true" />

function Lane({
  column: { status, tasks },
  part,
  drop,
  item,
  movable,
  view,
  onAdded,
}: {
  column: Column
  part: number
  drop: Slot | null
  item: (id: string) => ItemProps | null
  movable: (id: string) => boolean
  view: ProjectViewState
  onAdded: (statusId: string) => void
}) {
  const { setNodeRef } = useDroppable({ id: status.id })
  const add = useRef<HTMLButtonElement>(null)
  const adding = view.adding === status.id
  const headingId = `lane-${status.id}`
  return (
    <section className={`lane ${drop ? 'lane-over' : ''}`} data-lane={status.id} aria-labelledby={headingId}>
      <div className="lane-head">
        <StatusMark category={status.category} colour={status.colour} part={part} />
        <h2 id={headingId} className="ui-trunc">
          {status.name}
        </h2>
        <span className="faint">{tasks.length}</span>
        <IconButton
          ref={add}
          icon="plus"
          label={`Add a task to ${status.name}`}
          unavailable={view.addingNeeds}
          onClick={() => view.setAdding(adding ? null : status.id)}
        />
      </div>
      <ol ref={setNodeRef} className="lane-list">
        {tasks.map(({ id }) => {
          const props = item(id)
          return (
            props && (
              <Fragment key={id}>
                {drop?.after === id && <Drop />}
                <Card {...props} movable={movable(id)} />
              </Fragment>
            )
          )
        })}
        {drop && drop.after === null && <Drop />}
        {tasks.length === 0 && !adding && <li className="lane-empty">Nothing here</li>}
        {adding && (
          <QuickAdd
            projectId={view.project.id}
            status={status}
            onAdded={onAdded}
            onClose={() => {
              view.setAdding(null)
              add.current?.focus()
            }}
          />
        )}
      </ol>
    </section>
  )
}

const Card = memo(function Card({ movable, ...item }: ItemProps & { movable: boolean }) {
  const { id } = item.task
  const { setNodeRef, listeners, isDragging } = useDraggable({ id, disabled: !movable })
  return (
    <li
      ref={setNodeRef}
      data-card={id}
      className={`card ${item.status.category === 'finished' ? 'card-done' : ''} ${isDragging ? 'card-dragged' : ''}`}
      {...listeners}
    >
      <CardContent {...item} />
    </li>
  )
})
