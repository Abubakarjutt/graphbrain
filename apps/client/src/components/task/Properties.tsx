import { announce, Button, ButtonBase, Icon, Input, Popover, useToast } from '@graphbrain/ui'
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router'
import { setTaskLabels } from '../../data/tasks'
import { addDays, dueWords, shortDate } from '../../lib/days'
import { NOT_SHOWN, useActor } from '../../lib/directory'
import { partOf, toProject, useProject } from '../../lib/projects'
import { labelIds } from '../../lib/tasks'
import { useChosen } from '../project/Inline'
import { Dot, StatusMark } from '../project/Marks'
import { AssigneeMark, Due, LabelMark, PRIORITY_NAMES, PriorityMark } from '../project/TaskMarks'
import { useTaskChange, type MenuKind } from '../project/TaskMenu'
import { useOpenTask } from './context'

/** Status, date, assignee, priority and labels. Each is a button that opens its choices, or says why it cannot. */
export function Properties() {
  const { task, rights, statuses, labels, directory, why, openMenu } = useOpenTask()
  const status = statuses.find(({ id }) => id === task.statusId)
  const assignee = task.assigneeId === null ? undefined : directory.person.get(task.assigneeId)
  const who = task.assigneeId === null ? 'No one' : (assignee?.name ?? NOT_SHOWN)
  const mine = new Set(labelIds(task))
  const menu = (kind: MenuKind) => (at: HTMLElement) => openMenu(kind, task.id, at)
  const may = rights.editAll ? undefined : why()
  const none = (text: string) => <span className="none">{text}</span>
  return (
    <dl className="props">
      <dt>Status</dt>
      <dd>
        <Prop label="Status" value={status?.name ?? 'Unknown'} menu onOpen={menu('status')} unavailable={may}>
          {status && <StatusMark {...status} part={partOf(statuses, status.id)} />}
          <span className="ui-trunc">{status?.name ?? 'Unknown'}</span>
        </Prop>
      </dd>
      <dt>Due</dt>
      <dd>
        <DueDate unavailable={may} />
      </dd>
      <dt>Assignee</dt>
      <dd>
        <Prop
          label="Assignee"
          value={who}
          menu
          onOpen={menu('assign')}
          unavailable={rights.assign || rights.pickUp ? undefined : why(true)}
        >
          <AssigneeMark person={assignee} />
          {task.assigneeId === null ? none(who) : <span className="ui-trunc">{who}</span>}
        </Prop>
      </dd>
      <dt>Priority</dt>
      <dd>
        <Prop label="Priority" value={PRIORITY_NAMES[task.priority]} menu onOpen={menu('priority')} unavailable={may}>
          <PriorityMark priority={task.priority} />
          {task.priority === 'none' ? none('None') : PRIORITY_NAMES[task.priority]}
        </Prop>
      </dd>
      {task.parentId === null && (
        <>
          <dt>Labels</dt>
          <dd className="props-wide">
            <Labels unavailable={may}>
              {labels.filter(({ id }) => mine.has(id)).map((label) => <LabelMark key={label.id} label={label} />)}
              {mine.size === 0 && none('None')}
            </Labels>
          </dd>
        </>
      )}
    </dl>
  )
}

function Prop({
  ref,
  label,
  value,
  onOpen,
  unavailable,
  menu,
  expanded,
  children,
}: {
  ref?: RefObject<HTMLButtonElement | null>
  label: string
  /** What is chosen, in words. */
  value: string
  onOpen: (at: HTMLElement) => void
  unavailable: string | undefined
  /** It opens a menu, and not a small dialog. */
  menu?: boolean
  expanded?: boolean
  children: ReactNode
}) {
  return (
    <ButtonBase
      ref={ref}
      className="prop"
      aria-label={`${label}: ${value}`}
      aria-haspopup={menu ? 'menu' : 'dialog'}
      aria-expanded={expanded}
      unavailable={unavailable}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      {children}
    </ButtonBase>
  )
}

/** The days that are one click away. No day twice. */
export function dueChoices(today: string): { name: string; day: string }[] {
  const weekday = new Date(today).getUTCDay()
  const choices = [
    { name: 'Today', day: today },
    { name: 'Tomorrow', day: addDays(today, 1) },
    { name: 'Friday', day: addDays(today, (12 - weekday) % 7) },
    { name: 'Next Monday', day: addDays(today, ((8 - weekday) % 7) || 7) },
  ]
  return choices.filter(({ day }, i) => choices.findIndex((one) => one.day === day) === i)
}

function DueDate({ unavailable }: { unavailable: string | undefined }) {
  const { task, name, statuses, today } = useOpenTask()
  const change = useTaskChange()
  const [open, setOpen] = useState(false)
  const [problem, setProblem] = useState<string>()
  const anchor = useRef<HTMLButtonElement>(null)
  const finished = statuses.find(({ id }) => id === task.statusId)?.category === 'finished'
  const due = task.dueDate === null ? undefined : dueWords(task.dueDate, today)
  const said = !due ? 'No date' : due.daysLate > 0 && !finished ? `${due.text}, overdue` : due.text
  function choose(dueDate: string | null) {
    setOpen(false)
    anchor.current?.focus()
    void change({ id: task.id, dueDate }, `${name}: ${dueDate ? `due ${shortDate(dueDate, today)}` : 'no due date'}`)
  }
  return (
    <>
      <Prop
        ref={anchor}
        label="Due"
        value={said}
        expanded={open}
        unavailable={unavailable}
        onOpen={() => {
          setProblem(undefined)
          setOpen(!open)
        }}
      >
        {task.dueDate === null ? <span className="none">No date</span> : <Due date={task.dueDate} today={today} finished={finished} />}
      </Prop>
      <Popover open={open} anchor={anchor} label="Due date" onClose={() => setOpen(false)}>
        {dueChoices(today).map(({ name, day }) => (
          <button key={day} type="button" className="ui-menu-item" aria-pressed={task.dueDate === day} onClick={() => choose(day)}>
            <span className="ui-menu-label">{name}</span>
            <small>{shortDate(day, today)}</small>
            {task.dueDate === day && <Icon name="check" />}
          </button>
        ))}
        <hr />
        <form
          className="due-other"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            const day = String(new FormData(e.currentTarget).get('day'))
            // The browser gives nothing for half a date.
            if (!/^[12]\d{3}-/.test(day)) return setProblem('Enter a whole date')
            choose(day)
          }}
        >
          <Input label="Another day" type="date" name="day" defaultValue={task.dueDate ?? today} error={problem} />
          <Button type="submit">Set</Button>
        </form>
        {task.dueDate !== null && (
          <>
            <hr />
            <button type="button" className="ui-menu-item" onClick={() => choose(null)}>
              <span className="ui-menu-label">No date</span>
            </button>
          </>
        )}
      </Popover>
    </>
  )
}

function Labels({ unavailable, children }: { unavailable: string | undefined; children: ReactNode }) {
  const { task, labels, name } = useOpenTask()
  const { project, manages, path } = useProject()
  const actor = useActor()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const [chosen, choose] = useChosen(task.labels)
  const ids = labelIds({ labels: chosen })
  const mine = new Set(labelIds(task))
  function toggle(id: string, on: boolean, label: string) {
    const next = on ? [...ids, id] : ids.filter((one) => one !== id)
    const change = setTaskLabels(actor, { id: task.id, labelIds: next })
    choose(JSON.stringify(next.sort()), change)
    void change.then((outcome) =>
      outcome.ok ? announce(`${name}: ${label} ${on ? 'added' : 'removed'}`) : toast(outcome.message),
    )
  }
  return (
    <>
      <Prop
        ref={anchor}
        label="Labels"
        value={labels.flatMap(({ id, name }) => (mine.has(id) ? name : [])).join(', ') || 'None'}
        expanded={open} unavailable={unavailable} onOpen={() => setOpen(!open)}>
        <span className="prop-labels">{children}</span>
      </Prop>
      <Popover open={open} anchor={anchor} label="Labels" onClose={() => setOpen(false)}>
        {labels.map((label) => (
          <label key={label.id} className="ui-menu-item">
            <input
              type="checkbox"
              checked={ids.includes(label.id)}
              onChange={(e) => toggle(label.id, e.target.checked, label.name)}
            />
            <Dot colour={label.colour} />
            <span className="ui-menu-label ui-trunc">{label.name}</span>
          </label>
        ))}
        {labels.length === 0 && (
          <p className="menu-why">
            This project has no labels yet.{' '}
            {manages ? (
              <Link className="link" to={path('/settings')} state={toProject(project)}>
                Add some in the settings
              </Link>
            ) : (
              'A project manager adds them in the settings.'
            )}
          </p>
        )}
      </Popover>
    </>
  )
}
