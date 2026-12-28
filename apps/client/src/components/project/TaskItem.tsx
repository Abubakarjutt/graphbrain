import { Icon } from '@graphbrain/ui'
import { memo, type ReactNode } from 'react'
import { shortDate } from '../../lib/days'
import type { Label, Status } from '../../lib/projects'
import { labelIds, taskName, type MyTask, type Task } from '../../lib/tasks'
import { StatusMark, Swatch } from './Marks'
import { AssigneeMark, Count, Due, LabelMark, PRIORITY_NAMES, PriorityMark, Strand, TaskKey } from './TaskMarks'

/**
 * What a card and a row show. Everything in it stays the same object until it changes, because a
 * board can have hundreds. Presses are for whoever draws the list: `data-id` is on the link,
 * and `data-menu` on a button that opens a menu.
 */
export type ItemProps = {
  task: Task
  projectKey: string
  status: Status
  /** The address of the task. */
  href: string
  assignee: { name: string; photo: string | null } | undefined
  /** Whether each subtask is finished, as '1' and '0'. */
  strand: string
  labels?: ReadonlyMap<string, Label>
  today: string
  /** A change of it was not accepted. */
  refused: boolean
  /** It is the one that is open. */
  open: boolean
  /** The arrow keys are here. */
  current: boolean
}

function describe({ task, projectKey, status, assignee, today }: ItemProps) {
  const { priority, dueDate } = task
  const facts = [
    status.name,
    ...(priority === 'none' ? [] : [PRIORITY_NAMES[priority]]),
    assignee?.name ?? 'no assignee',
    ...(dueDate ? [`due ${shortDate(dueDate, today)}`] : []),
    ...(dueDate && dueDate < today && status.category !== 'finished' ? ['overdue'] : []),
  ]
  return `${taskName(task, projectKey)} ${task.title}. ${facts.join(', ')}`
}

function TaskLink(props: ItemProps & { className?: string; expanded?: boolean }) {
  const { task, href, open, current, className = '', expanded } = props
  return (
    <a
      href={href}
      data-id={task.id}
      className={`task-link ${className}`}
      tabIndex={current ? 0 : -1}
      draggable={false}
      aria-current={open || undefined}
      aria-expanded={expanded}
      aria-label={describe(props)}
    >
      {task.title}
    </a>
  )
}

const RefusedMark = () => (
  <span className="refused-mark" title="A change was not accepted. Open Sync status in the sidebar to see why.">
    <Icon name="alert" />
    <span className="ui-sr">A change was not accepted</span>
  </span>
)

/** Out of the Tab order: the letters A, S and P open the same menus from the task. */
const MenuButton = ({ kind, className, label, children }: { kind: string; className: string; label: string; children: ReactNode }) => (
  <button type="button" tabIndex={-1} className={className} data-menu={kind} aria-haspopup="menu" aria-label={label} title={label}>
    {children}
  </button>
)
const PriorityButton = ({ task: { priority } }: { task: Task }) =>
  priority === 'none' ? null : (
    <MenuButton kind="priority" className="prio-btn" label={`Priority: ${PRIORITY_NAMES[priority]}`}>
      <PriorityMark priority={priority} />
    </MenuButton>
  )
const AssigneeButton = ({ assignee }: Pick<ItemProps, 'assignee'>) => (
  <MenuButton kind="assign" className="person-btn" label={`Assignee: ${assignee?.name ?? 'no one'}`}>
    <AssigneeMark person={assignee} />
  </MenuButton>
)
const labelsOf = (task: Task, labels: ReadonlyMap<string, Label> | undefined) =>
  labelIds(task)
    .flatMap((id) => labels?.get(id) ?? [])
    .sort((a, b) => a.name.localeCompare(b.name))
const strandOf = (strand: string) => [...strand].map((one) => one === '1')

/** Goes into an element with the class `card`. */
export const CardContent = memo(function CardContent(props: ItemProps) {
  const { task, projectKey, status, strand, labels, today, refused, assignee } = props
  const shown = labelsOf(task, labels)
  return (
    <>
      <div className="card-top">
        <TaskKey task={task} projectKey={projectKey} />
        {refused && <RefusedMark />}
        <PriorityButton task={task} />
      </div>
      <h3>
        <TaskLink {...props} />
      </h3>
      {shown.length > 0 && (
        <div className="card-labels">
          {shown.map((label) => (
            <LabelMark key={label.id} label={label} />
          ))}
        </div>
      )}
      <div className="card-foot">
        <Strand finished={strandOf(strand)} />
        <Due date={task.dueDate} today={today} finished={status.category === 'finished'} />
        <Count icon="talk" n={task.talk} one="comment" />
        <Count icon="clip" n={task.files} one="file" />
        <AssigneeButton assignee={assignee} />
      </div>
    </>
  )
})

type RowProps = ItemProps & {
  /** How full the mark of the status is. */
  part: number
  /** Below its task, and whether it is the last one there. */
  sub?: 'more' | 'last'
  /** Its subtasks are shown. Without any, leave it out. */
  unfolded?: boolean
  /** Of My tasks, which are from several projects. */
  mine?: MyTask
}

export const TaskRow = memo(function TaskRow(props: RowProps) {
  const { task, projectKey, status, part, strand, labels, today, refused, assignee, sub, unfolded, mine } = props
  const finished = status.category === 'finished'
  return (
    <li
      data-card={task.id}
      className={`row ${sub ? 'row-sub' : ''} ${sub === 'last' ? 'row-sub-last' : ''} ${finished ? 'row-done' : ''}`}
    >
      {!sub && !mine && unfolded === undefined && <span className="fold-gap" />}
      {unfolded !== undefined && (
        <button
          type="button"
          tabIndex={-1}
          className="fold"
          data-fold=""
          aria-expanded={unfolded}
          aria-label={`${unfolded ? 'Hide' : 'Show'} subtasks of ${taskName(task, projectKey)}`}
        >
          <Icon name="right" />
        </button>
      )}
      <MenuButton kind="status" className="mark-btn" label={`Status: ${status.name}`}>
        <StatusMark category={status.category} colour={status.colour} part={part} />
      </MenuButton>
      <TaskKey task={task} projectKey={projectKey} />
      <div className="row-main">
        <TaskLink {...props} className="ui-trunc" expanded={unfolded} />
        {refused && <RefusedMark />}
        {mine?.parentTitle && <span className="faint ui-trunc">in {mine.parentTitle}</span>}
        <Strand finished={strandOf(strand)} />
      </div>
      {mine ? (
        <>
          <span className="row-project">
            <Swatch colour={mine.projectColour} />
            <span className="ui-trunc">{mine.projectName}</span>
          </span>
          <span className="row-status ui-trunc">{status.name}</span>
        </>
      ) : (
        <span className="row-labels">
          {labelsOf(task, labels).map((label) => (
            <LabelMark key={label.id} label={label} />
          ))}
        </span>
      )}
      <span className="row-prio">
        <PriorityButton task={task} />
      </span>
      <span className="row-due">
        <Due date={task.dueDate} today={today} finished={finished} />
      </span>
      {!mine && <AssigneeButton assignee={assignee} />}
    </li>
  )
})
