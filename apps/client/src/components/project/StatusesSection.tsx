import type { StatusCategory } from '@graphbrain/domain'
import { announce, Button, Dialog, IconButton, Select } from '@graphbrain/ui'
import { useLayoutEffect, useRef, useState } from 'react'
import { deleteStatus, saveStatus } from '../../data/projects'
import { plural } from '../../lib/company'
import { useActor } from '../../lib/directory'
import { freshColour, partOf, useProject, type Status } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { AddRow, InlineName, RowProblem, useChosen, useRowChanges } from './Inline'
import { ColourButton, StatusMark } from './Marks'

const KINDS: [StatusCategory, string][] = [
  ['not_started', 'Not started'],
  ['in_progress', 'In progress'],
  ['finished', 'Finished'],
]
const KIND_NAMES = Object.fromEntries(KINDS) as Record<StatusCategory, string>

/** `binned` are those in the bin, which keep their status for when they are restored. */
type Count = { id: string; live: number; binned: number }
const COUNTS = `select status_id as id, sum(deleted_at is null) as live, sum(deleted_at is not null) as binned
  from tasks where project_id = ? group by status_id`

export function StatusesSection({ statuses }: { statuses: readonly Status[] }) {
  const { project, archived } = useProject()
  const actor = useActor()
  const counts = useRows<Count>(COUNTS, [project.id])
  const { run, problemOf } = useRowChanges()
  const [deleting, setDeleting] = useState<Status | null>(null)
  const list = useRef<HTMLUListElement>(null)
  const adding = useRef<HTMLDivElement>(null)

  // The page takes a row out and puts it back when it moves, and its button loses focus by that.
  const moved = useRef<{ id: string; by: string } | null>(null)
  const order = statuses.map(({ id }) => id).join()
  useLayoutEffect(() => {
    const last = moved.current
    if (!last) return
    moved.current = null
    list.current?.querySelector<HTMLElement>(`[data-id="${last.id}"] [data-move="${last.by}"]`)?.focus()
    const at = statuses.findIndex(({ id }) => id === last.id)
    if (at >= 0) announce(`${statuses[at]!.name}, ${at + 1} of ${statuses.length}`)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the order changes
  }, [order])

  const save = (values: Omit<Parameters<typeof saveStatus>[1], 'projectId'>) =>
    saveStatus(actor, { projectId: project.id, ...values })
  function move(at: number, by: 'up' | 'down') {
    const { id } = statuses[at]!
    const [before, after] = by === 'up' ? [at - 2, at - 1] : [at + 1, at + 2]
    moved.current = { id, by }
    void run(id, save({ id, before: statuses[before]?.id ?? null, after: statuses[after]?.id ?? null }))
  }
  /** Why this one has to stay. */
  function needed({ id, category }: Status) {
    if (category === 'in_progress' || statuses.some((one) => one.id !== id && one.category === category)) return undefined
    return `A project needs a status for ${category === 'finished' ? 'finished work' : 'work that is not started'}. Add another one first.`
  }

  return (
    <>
      <ul ref={list} className="set-list">
        {statuses.map((status, at) => {
          const { id, name, category, colour } = status
          const mark = <StatusMark category={category} colour={colour} part={partOf(statuses, id)} />
          if (archived) {
            return (
              <li key={id}>
                <div className="set-row">
                  {mark}
                  <span className="set-name ui-trunc">{name}</span>
                  <span className="faint">{KIND_NAMES[category]}</span>
                </div>
              </li>
            )
          }
          return (
            <li key={id} data-id={id}>
              <div className="set-row">
                <ColourButton of={name} value={colour} onChange={(one) => void run(id, save({ id, colour: one }))}>
                  {mark}
                </ColourButton>
                <InlineName value={name} label={`Name of ${name}`} onSave={(text) => save({ id, name: text })} />
                <KindSelect name={name} value={category} onChange={(kind) => run(id, save({ id, category: kind }))} />
                <IconButton
                  icon="up"
                  data-move="up"
                  label={`Move ${name} up`}
                  tip="Move up"
                  unavailable={at === 0 ? 'It is the first one.' : undefined}
                  onClick={() => move(at, 'up')}
                />
                <IconButton
                  icon="down"
                  data-move="down"
                  label={`Move ${name} down`}
                  tip="Move down"
                  unavailable={at === statuses.length - 1 ? 'It is the last one.' : undefined}
                  onClick={() => move(at, 'down')}
                />
                <IconButton
                  icon="bin"
                  label={`Delete ${name}`}
                  tip="Delete"
                  unavailable={needed(status)}
                  onClick={() => setDeleting(status)}
                />
              </div>
              <RowProblem>{problemOf(id)}</RowProblem>
            </li>
          )
        })}
      </ul>
      {!archived && (
        <div ref={adding}>
          <AddRow
            label="New status"
            placeholder="Such as Waiting for customer"
            button="Add status"
            onAdd={(name) =>
              save({
                name,
                colour: freshColour(statuses),
                before: null,
                after: statuses.find(({ category }) => category === 'finished')?.id ?? null,
              })
            }
          />
        </div>
      )}
      {deleting && counts && (
        <DeleteStatus
          status={deleting}
          others={statuses.filter(({ id }) => id !== deleting.id)}
          count={counts.find(({ id }) => id === deleting.id)}
          onClose={() => setDeleting(null)}
          onDelete={(moveTo) => {
            const { id, name } = deleting
            setDeleting(null)
            void run(id, deleteStatus(actor, { id, moveTo }), `${name} deleted`).then((gone) => {
              if (gone) adding.current?.querySelector('input')?.focus() // the button that was pressed goes away
            })
          }}
        />
      )}
    </>
  )
}

function KindSelect({
  name,
  value,
  onChange,
}: {
  name: string
  value: StatusCategory
  onChange: (kind: StatusCategory) => Promise<boolean>
}) {
  const [shown, choose] = useChosen(value)
  return (
    <select
      className="ui-input set-kind"
      aria-label={`Kind of ${name}`}
      value={shown}
      onChange={(e) => {
        const kind = e.target.value as StatusCategory
        choose(kind, onChange(kind))
      }}
    >
      {KINDS.map(([kind, words]) => (
        <option key={kind} value={kind}>
          {words}
        </option>
      ))}
    </select>
  )
}

function DeleteStatus({
  status,
  others,
  count,
  onClose,
  onDelete,
}: {
  status: Status
  others: Status[]
  count: Count | undefined
  onClose: () => void
  onDelete: (moveTo: string) => void
}) {
  // The one before it, or of the same kind, is the likeliest.
  const near = others.find(({ category }) => category === status.category) ?? others[0]!
  const [moveTo, setMoveTo] = useState(near.id)
  const { live = 0, binned = 0 } = count ?? {}
  return (
    <Dialog
      open
      title={`Delete ${status.name}?`}
      onClose={onClose}
      onSubmit={() => onDelete(others.some(({ id }) => id === moveTo) ? moveTo : near.id)}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Keep it
          </Button>
          <Button type="submit" variant="danger">
            Delete status
          </Button>
        </>
      }
    >
      {live + binned === 0 ? (
        <p>No task has this status.</p>
      ) : (
        <Select
          label={live > 0 ? `Move ${plural(live, 'task')} to` : `Move ${plural(binned, 'task')} in the bin to`}
          help={live > 0 && binned > 0 ? `${plural(binned, 'more task')} in the bin get it too.` : undefined}
          value={moveTo}
          onChange={(e) => setMoveTo(e.target.value)}
        >
          {others.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      )}
    </Dialog>
  )
}
