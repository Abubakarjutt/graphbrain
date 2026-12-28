import { PRIORITIES, type Priority } from '@graphbrain/domain'
import { Icon } from '@graphbrain/ui'
import type { ReactNode } from 'react'
import { plural } from '../../lib/company'
import { dueWords, shortDate } from '../../lib/days'
import type { Label } from '../../lib/projects'
import { taskName, type Task } from '../../lib/tasks'
import { PersonAvatar } from '../PersonAvatar'
import { Dot } from './Marks'

// The small parts of a task, for cards, rows and the panel. They use `title` and not a tip of
// packages/ui, because a board can have thousands of them.

export const PRIORITY_NAMES: Record<Priority, string> = {
  none: 'No priority',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
}

/** Bars that fill, so that priorities differ by more than colour. Write the name next to it, or in a label. */
export function PriorityMark({ priority }: { priority: Priority }) {
  const n = PRIORITIES.indexOf(priority)
  return (
    <svg className="prio" viewBox="0 0 14 14" aria-hidden="true">
      {priority === 'urgent' ? (
        <>
          <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--danger)" />
          <path d="M7 3.8v3.6M7 9.9v.1" stroke="var(--on-danger)" strokeWidth="1.7" strokeLinecap="round" />
        </>
      ) : n === 0 ? (
        <path d="M2.5 7H4M6.25 7h1.5M10 7h1.5" stroke="var(--text-3)" strokeWidth="1.5" strokeLinecap="round" />
      ) : (
        [0, 1, 2].map((i) => (
          <rect key={i} x={1.5 + i * 4} y={8.5 - i * 3} width="3" height={4 + i * 3} rx="1" fill={`var(--${i < n ? 'text-2' : 'line'})`} />
        ))
      )}
    </svg>
  )
}

/** "WEB-12", or a mark until the task has a number. */
export function TaskKey({ task, projectKey }: { task: Pick<Task, 'number'>; projectKey: string }) {
  if (task.number !== null) return <span className="key">{taskName(task, projectKey)}</span>
  return (
    <span className="key pending-mark" title="Saved on this device. It gets its number once it is uploaded.">
      <Icon name="upload" />
      <span className="ui-sr">Not uploaded yet</span>
    </span>
  )
}

/** Nothing without a date. */
export function Due({ date, today, finished }: { date: string | null; today: string; finished: boolean }) {
  if (date === null) return null
  // Once finished, only the date itself is of interest.
  if (finished) return <span className="due">{shortDate(date, today)}</span>
  const { text, daysLate } = dueWords(date, today)
  const late = daysLate > 0
  return (
    <span className={`due ${late ? 'due-late' : daysLate === 0 ? 'due-today' : ''}`} title={late ? `${plural(daysLate, 'day')} overdue` : undefined}>
      <Icon name={late ? 'alert' : 'cal'} />
      {text}
      {late && <span className="ui-sr">, overdue</span>}
    </span>
  )
}

/** Subtasks as a strand of the graph in the logo: a node for each, filled when it is finished. */
export function Strand({ finished }: { finished: readonly boolean[] }) {
  const n = finished.length
  if (n === 0) return null
  const done = finished.filter(Boolean).length
  const text = `${done} of ${plural(n, 'subtask')} finished`
  return (
    <span className="strand" title={text}>
      {n <= 6 && (
        <svg width={n * 9 - 2} height="8" aria-hidden="true">
          <line x1="3.5" x2={n * 9 - 5.5} y1="4" y2="4" />
          {finished.map((one, i) => (
            <circle key={i} className={one ? 'on' : undefined} cx={3.5 + i * 9} cy="4" r="2.8" />
          ))}
        </svg>
      )}
      <span aria-hidden="true">
        {done}/{n}
      </span>
      <span className="ui-sr">{text}</span>
    </span>
  )
}

export const LabelMark = ({ label }: { label: Label }) => (
  <span className="label">
    <Dot colour={label.colour} />
    {label.name}
  </span>
)

/** Whoever has the task, or an empty place. Decoration only. */
export const AssigneeMark = ({ person }: { person: { name: string; photo: string | null } | undefined }) =>
  person ? (
    <PersonAvatar name={person.name} path={person.photo} />
  ) : (
    <span className="ui-avatar ui-avatar-none" aria-hidden="true">
      <Icon name="person" />
    </span>
  )

/** How many comments or files, where there are any. */
export function Count({ icon, n, one }: { icon: 'talk' | 'clip'; n: number; one: string }): ReactNode {
  if (n === 0) return null
  return (
    <span className="count" title={plural(n, one)}>
      <Icon name={icon} />
      <span aria-hidden="true">{n}</span>
      <span className="ui-sr">{plural(n, one)}</span>
    </span>
  )
}
