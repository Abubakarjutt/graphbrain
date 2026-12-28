import { canSeeProject } from '@graphbrain/domain'
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  MenuItem,
  Popover,
  SidePanel,
  useToast,
  type SidePanelHandle,
} from '@graphbrain/ui'
import { useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { useHref, useNavigate } from 'react-router'
import { binTask, pickUpTask, restoreTask, updateTask } from '../../data/tasks'
import { plural, useCompany } from '../../lib/company'
import { useActor, useDirectory } from '../../lib/directory'
import { useNow } from '../../lib/now'
import { toProject, useLabels, useProject, useProjectPeople, useStatuses } from '../../lib/projects'
import { rightsTo, taskName, useToday, whyNot } from '../../lib/tasks'
import { AboutChanges } from '../ChangeLists'
import { InlineName } from '../project/Inline'
import { Swatch } from '../project/Marks'
import { useTaskMenu, type MenuTask } from '../project/TaskMenu'
import { Ask } from './Ask'
import { TaskContext, useOpenTask, type OpenTaskState } from './context'
import { copyPlain } from './copyText'
import { Description } from './Description'
import { Files, useAddFiles } from './Files'
import { Properties } from './Properties'
import { Subtasks } from './Subtasks'
import { Composer, Talk, type TalkTab } from './Talk'
import './task.css'
import { useTask } from './useTask'

export type TaskPanelProps = {
  ref?: Ref<SidePanelHandle>
  taskId: string
  /** The tasks beside it, in the order in which they are shown: for previous and next. */
  order: readonly string[]
  /** Another task: the previous one, a subtask, the one it belongs to. */
  onOpen: (id: string) => void
  onClose: () => void
  /** Focus goes back to the task in the list. */
  returnFocus?: () => void
}

/**
 * A task beside the board or the list: everything about it, and what this person may do with it. It belongs to
 * the project of ProjectContext, so a page of several projects puts one around it, made with `openInfo`.
 */
export function TaskPanel({ ref, taskId, order, onOpen, onClose, returnFocus }: TaskPanelProps) {
  const { project, archived, rights: actorRights, manages } = useProject()
  const { membershipId: me } = useCompany()
  const read = useTask(taskId)
  // Until the next one is read the last one stays, and with it the button that was pressed.
  const [last, setLast] = useState(read)
  if (read !== undefined && read !== last) setLast(read)
  const info = read ?? (read === undefined && last?.task.projectId === project.id ? last : read)
  const directory = useDirectory()
  const statuses = useStatuses(project.id)
  const labels = useLabels(project.id)
  const people = useProjectPeople(project.id, directory)
  const today = useToday()
  const now = useNow()
  const [wide, setWide] = useState(false)
  const [tab, setTab] = useState<TalkTab>('comments')
  const menuButton = useRef<HTMLElement | null>(null)
  const body = useRef<HTMLDivElement>(null)

  const nameOf = (id: string) => directory?.person.get(id)?.name
  const mentionable = useMemo(
    () => (people ?? []).filter(({ person }) => person.status === 'active').map(({ person }) => ({ id: person.id, name: person.name })),
    [people],
  )
  const closed = archived
    ? 'This project is archived. Nothing in it can change.'
    : info?.binned
      ? `This task is in the bin. ${manages ? 'Restore it to change it.' : 'Only a project manager can restore it.'}`
      : undefined

  const { open: openMenu, menu } = useTaskMenu({
    find(id): MenuTask | undefined {
      if (!info || !statuses || !people) return undefined
      const task = id === info.task.id ? info.task : info.subtasks.find((one) => one.id === id)
      if (!task) return undefined
      return {
        ...{ task, statuses, people, me, name: taskName(task, project.key) },
        rights: task === info.task ? info.rights : rightsTo(task, info.task, actorRights, closed !== undefined),
        why: (assigning) => closed ?? whyNot(task, { archived, me, nameOf, assigning }),
      }
    },
    returnFocus: () => menuButton.current?.focus(),
  })

  const at = order.indexOf(taskId)
  const step = (by: 1 | -1) => {
    const next = order[at < 0 ? (by > 0 ? 0 : order.length - 1) : at + by]
    if (next !== undefined) onOpen(next)
  }
  const shell = {
    ...{ ref, onClose, returnFocus, label: 'Task' },
    className: `task-panel ${wide ? 'task-panel-wide' : ''}`,
    ...(order.length > 0 ? { onStep: step, stepLabels: ['Previous task', 'Next task'] as [string, string] } : {}),
    position: at >= 0 ? `${at + 1} of ${order.length}` : undefined,
  }
  const wideButton = (
    <IconButton
      icon={wide ? 'narrow' : 'wide'}
      label={wide ? 'Back to the side' : 'Use the whole width'}
      onClick={() => setWide(!wide)}
    />
  )
  if (info === null) {
    return (
      <SidePanel {...shell} title="This task is not here" heading={<span />}>
        <EmptyState title="This task is not here" action={<Button onClick={onClose}>Close</Button>}>
          It was deleted for good, or it is in a project that you cannot see.
        </EmptyState>
      </SidePanel>
    )
  }
  if (!info || !directory || !statuses || !labels || !people) {
    // Without a title it would announce itself twice.
    return <aside className="ui-panel task-panel" aria-label="Task" aria-busy="true" />
  }

  const { task } = info
  const name = taskName(task, project.key)
  const state: OpenTaskState = {
    ...info,
    ...{ name, me, directory, statuses, labels, people, mentionable, nameOf, closed, today, now, onOpen },
    why: (assigning) => closed ?? whyNot(task, { archived, me, nameOf, assigning }),
    openMenu(kind, id, button) {
      menuButton.current = button
      openMenu(kind, id, button)
    },
  }
  return (
    <TaskContext value={state}>
      <SidePanel
        {...shell}
        title={`${name}, ${task.title}`}
        actions={
          <>
            <CopyLink />
            <MoreMenu onDeleted={onClose} />
            {wideButton}
          </>
        }
        heading={<Head key={task.id} />}
        footer={
          closed || !canSeeProject(actorRights) ? undefined : (
            <Composer
              key={task.id}
              onSent={() => {
                setTab('comments')
                requestAnimationFrame(() =>
                  body.current?.querySelector('.talk > li:last-child')?.scrollIntoView({ block: 'nearest' }),
                )
              }}
            />
          )
        }
      >
        <DropFiles ref={body} key={task.id}>
          <Properties />
          <Description />
          {task.parentId === null && <Subtasks />}
          <Files />
          <Talk tab={tab} onTab={setTab} />
        </DropFiles>
        {menu}
      </SidePanel>
    </TaskContext>
  )
}

/** Files can be dropped anywhere on the task. */
function DropFiles({ ref, children }: { ref: Ref<HTMLDivElement>; children: ReactNode }) {
  const { add, why } = useAddFiles()
  const [over, setOver] = useState(false)
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files')
  return (
    <div
      ref={ref}
      className={`task-drop ${over ? 'task-drop-over' : ''}`}
      onDragOverCapture={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = why ? 'none' : 'copy'
        setOver(!why)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      }}
      onDropCapture={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault() // the browser would open it in place of the app
        e.stopPropagation()
        setOver(false)
        void add([...e.dataTransfer.files])
      }}
    >
      {children}
      {over && (
        <p className="task-drop-hint" aria-hidden="true">
          <Icon name="clip" /> Drop to attach
        </p>
      )}
    </div>
  )
}

/** Where it belongs, its title, and what is special about it now. */
function Head() {
  const { task, parent, rights, name, binned, directory, closed, why, onOpen } = useOpenTask()
  const { project, archived, manages, path } = useProject()
  const actor = useActor()
  const toast = useToast()
  const navigate = useNavigate()
  const run = async (change: ReturnType<typeof pickUpTask>, done: string) => {
    const outcome = await change
    toast(outcome.ok ? done : outcome.message)
  }
  return (
    <>
      <AboutChanges pending={false} refusals={directory.refusals} about={(change) => change.aboutId === task.id} />
      {task.number === null && (
        <div className="panel-note">
          <Icon name="upload" />
          <span>Saved on this device. It gets its number once it is uploaded.</span>
        </div>
      )}
      <nav className="crumb" aria-label="Where this task belongs">
        <Swatch colour={project.colour} />
        <button type="button" className="ui-trunc" onClick={() => void navigate(path(), { state: toProject(project) })}>
          {project.name}
        </button>
        {parent && (
          <>
            <Icon name="right" />
            <button type="button" className="ui-trunc" onClick={() => onOpen(parent.id)}>
              {taskName(parent, project.key)} {parent.title}
            </button>
          </>
        )}
        <Icon name="right" />
        <span className="crumb-key">{name}</span>
      </nav>
      <h2 className="task-title">
        {rights.editText ? (
          <InlineName wraps label="Title" value={task.title} onSave={(title) => updateTask(actor, { id: task.id, title })} />
        ) : (
          <span className="task-title-text" data-heading tabIndex={-1}>
            {task.title}
          </span>
        )}
      </h2>
      {!rights.editAll && (
        <div className="panel-note panel-note-calm">
          <Icon name={binned ? 'bin' : archived ? 'archive' : 'ban'} />
          <span>
            {closed ??
              (rights.editText && task.assigneeId === null
                ? 'Nobody is assigned yet. You can change the text of a task you made. Pick it up to change the rest.'
                : why())}
            {!closed && ' You can comment, attach files and mention people.'}
            {rights.pickUp && (
              <Button
                icon="person"
                tip="Assign this task to yourself"
                onClick={() => void run(pickUpTask(actor, { id: task.id }), `${name} is yours`)}
              >
                Pick up
              </Button>
            )}
            {binned && manages && !archived && (
              <Button onClick={() => void run(restoreTask(actor, { id: task.id }), `${name} restored`)}>Restore task</Button>
            )}
          </span>
        </div>
      )}
    </>
  )
}

function CopyLink() {
  const { task } = useOpenTask()
  const { path } = useProject()
  const toast = useToast()
  const href = useHref(path(`/${task.id}`))
  // In the Mac app the pages have no address on the web, and it does not know the web app's.
  const why = /^https?:$/.test(location.protocol) ? undefined : 'Links can be copied in the web app. The Mac app cannot do this yet.'
  return (
    <IconButton
      icon="link"
      label="Copy link"
      unavailable={why}
      onClick={() =>
        void copyPlain(new URL(href, location.origin).href).then((done) =>
          toast(done ? 'Link copied' : 'Copying is not allowed in this browser'),
        )
      }
    />
  )
}

const DELETING_NEEDS = 'You can delete tasks you created that nobody else has worked on.'

function MoreMenu({ onDeleted }: { onDeleted: () => void }) {
  const { task, subtasks, rights, name, closed } = useOpenTask()
  const { manages } = useProject()
  const actor = useActor()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const restore = async () => {
    const outcome = await restoreTask(actor, { id: task.id })
    toast(outcome.ok ? `${name} restored` : outcome.message)
  }
  async function remove(): Promise<string | void> {
    const outcome = await binTask(actor, { id: task.id })
    if (!outcome.ok) return outcome.message
    onDeleted()
    toast(`${name} moved to the bin`, manages ? { label: 'Undo', run: () => void restore() } : undefined)
  }
  const why = closed ?? (rights.delete ? undefined : DELETING_NEEDS)
  return (
    <>
      <IconButton ref={anchor} icon="more" label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
      <Popover open={open} anchor={anchor} alignEnd menu label="Task" onClose={() => setOpen(false)}>
        <MenuItem
          icon="copy"
          onSelect={() =>
            void copyPlain(`${name} ${task.title}`).then((done) =>
              toast(done ? 'Copied' : 'Copying is not allowed in this browser'),
            )
          }
        >
          Copy {name} and title
        </MenuItem>
        <hr />
        <MenuItem
          icon="bin"
          unavailable={why}
          onSelect={() => {
            // A manager can bring it back, so only others are asked first.
            if (!manages) return setAsking(true)
            void remove().then((problem) => problem && toast(problem))
          }}
        >
          Delete task
        </MenuItem>
        {why && <p className="menu-why">{why}</p>}
      </Popover>
      {asking && (
        <Ask title="Delete this task?" keep="Keep it" action="Delete task" onClose={() => setAsking(false)} onAgree={remove}>
          <p>
            {task.title}
            {subtasks.length > 0 && ` and its ${plural(subtasks.length, 'subtask')}`} will be in the project&apos;s bin for 30
            days. Only a project manager can bring it back.
          </p>
        </Ask>
      )}
    </>
  )
}
