import { PRIORITIES, type TaskRights } from '@graphbrain/domain'
import { announce, MenuItem, Popover, useToast } from '@graphbrain/ui'
import { useRef, useState } from 'react'
import type { Outcome } from '../../data/actions'
import { pickUpTask, updateTask, type TaskPatch } from '../../data/tasks'
import { useActor } from '../../lib/directory'
import { partOf, type ProjectPerson, type Status } from '../../lib/projects'
import type { Task } from '../../lib/tasks'
import { StatusMark } from './Marks'
import { AssigneeMark, PRIORITY_NAMES, PriorityMark } from './TaskMarks'

export type MenuKind = 'status' | 'priority' | 'assign'
const TITLES: Record<MenuKind, string> = { status: 'Status', priority: 'Priority', assign: 'Assignee' }

/** What a menu has to know about the task that it is for. */
export type MenuTask = {
  task: Task
  /** "WEB-12". */
  name: string
  rights: TaskRights
  /** Why it cannot be changed, or with `assigning` not be given away. */
  why: (assigning?: boolean) => string
  statuses: readonly Status[]
  people: readonly ProjectPerson[]
  /** My membership. */
  me: string
}

/** Saves a change of a task at once, and says when it was not possible. */
export function useTaskChange() {
  const actor = useActor()
  const toast = useToast()
  return async (change: { id: string; pickUp?: true } & TaskPatch, said: string): Promise<Outcome> => {
    const { pickUp, ...patch } = change
    const outcome = await (pickUp ? pickUpTask(actor, patch) : updateTask(actor, patch))
    if (outcome.ok) announce(said)
    else toast(outcome.message)
    return outcome
  }
}

/**
 * One menu for all tasks of a page: `open` it for one of them, next to a button or the task itself.
 * Who may not make the change is told why, and no menu opens.
 */
export function useTaskMenu({
  find,
  returnFocus,
  onStatus,
}: {
  find: (id: string) => MenuTask | undefined
  /** To the task, wherever it is after the change. */
  returnFocus: (id: string) => void
  /** After a new status was saved. */
  onStatus?: (task: MenuTask, status: Status) => void
}) {
  const toast = useToast()
  const change = useTaskChange()
  const [shown, setShown] = useState<{ kind: MenuKind; id: string } | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const about = shown ? find(shown.id) : undefined

  function open(kind: MenuKind, id: string, at: HTMLElement) {
    const one = find(id)
    if (!one) return
    if (shown?.kind === kind && shown.id === id) return setShown(null)
    const { rights, why } = one
    if (kind === 'assign' ? !rights.assign && !rights.pickUp : !rights.editAll) return toast(why(kind === 'assign'))
    anchor.current = at
    setShown({ kind, id })
  }

  const menu = shown && about && (
    <Popover
      key={`${shown.kind} ${shown.id}`}
      open
      menu
      anchor={anchor}
      label={`${TITLES[shown.kind]} of ${about.name}`}
      returnFocus={() => returnFocus(shown.id)}
      onClose={() => setShown(null)}
    >
      <Choices
        kind={shown.kind}
        about={about}
        onChoose={(patch, said) => {
          const status = about.statuses.find(({ id }) => id === patch.statusId)
          void change({ id: about.task.id, ...patch }, `${about.name}: ${said}`).then((outcome) => {
            if (outcome.ok && outcome.changed && status) onStatus?.(about, status)
          })
        }}
      />
    </Popover>
  )
  return { open, menu }
}

type Choose = (patch: TaskPatch & { pickUp?: true }, said: string) => void

function Choices({ kind, about, onChoose }: { kind: MenuKind; about: MenuTask; onChoose: Choose }) {
  const { task, rights, statuses, people, me } = about
  if (kind === 'status') {
    return statuses.map((status) => (
      <MenuItem
        key={status.id}
        media={<StatusMark {...status} part={partOf(statuses, status.id)} />}
        checked={status.id === task.statusId}
        onSelect={() => onChoose({ statusId: status.id }, status.name)}
      >
        {status.name}
      </MenuItem>
    ))
  }
  if (kind === 'priority') {
    return PRIORITIES.toReversed().map((priority) => (
      <MenuItem
        key={priority}
        media={<PriorityMark priority={priority} />}
        checked={priority === task.priority}
        onSelect={() => onChoose({ priority }, PRIORITY_NAMES[priority])}
      >
        {PRIORITY_NAMES[priority]}
      </MenuItem>
    ))
  }
  const active = people.filter(({ person }) => person.status === 'active')
  const mine = active.find(({ person }) => person.id === me)
  if (!rights.assign) {
    return (
      <MenuItem media={<AssigneeMark person={mine?.person} />} onSelect={() => onChoose({ pickUp: true }, 'yours')}>
        Pick up this task
      </MenuItem>
    )
  }
  return (
    <>
      {[...(mine ? [mine] : []), ...active.filter((one) => one !== mine)].map(({ person }) => (
        <MenuItem
          key={person.id}
          media={<AssigneeMark person={person} />}
          detail={person.id === me ? 'You' : undefined}
          checked={person.id === task.assigneeId}
          onSelect={() => onChoose({ assigneeId: person.id }, `assigned to ${person.name}`)}
        >
          {person.name}
        </MenuItem>
      ))}
      {active.length > 0 && <hr />}
      <MenuItem
        media={<AssigneeMark person={undefined} />}
        checked={task.assigneeId === null}
        onSelect={() => onChoose({ assigneeId: null }, 'assigned to no one')}
      >
        No one
      </MenuItem>
    </>
  )
}
