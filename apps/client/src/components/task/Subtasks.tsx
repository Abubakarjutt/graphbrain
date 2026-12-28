import { IconButton, useToast } from '@graphbrain/ui'
import { useState } from 'react'
import { createTask } from '../../data/tasks'
import { useActor } from '../../lib/directory'
import { partOf } from '../../lib/projects'
import { AddRow } from '../project/Inline'
import { StatusMark } from '../project/Marks'
import { AssigneeMark, Due, Strand } from '../project/TaskMarks'
import { useOpenTask } from './context'

/** The parts of a task, which can belong to different people. */
export function Subtasks() {
  const { task, subtasks, rights, statuses, directory, today, closed, onOpen, openMenu } = useOpenTask()
  const actor = useActor()
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const statusOf = (id: string) => statuses.find((status) => status.id === id)
  const isFinished = (id: string) => statusOf(id)?.category === 'finished'
  const why = closed ?? (rights.addSubtask ? undefined : 'Only the assignee or a project manager can break this task down.')
  return (
    <section className="section" aria-labelledby="task-subtasks">
      <div className="section-head">
        <h3 id="task-subtasks">Subtasks</h3>
        <Strand finished={subtasks.map(({ statusId }) => isFinished(statusId))} />
        <IconButton icon="plus" label="Add a subtask" aria-expanded={adding} unavailable={why} onClick={() => setAdding(!adding)} />
      </div>
      {subtasks.length > 0 && (
        <ol className="subs">
          {subtasks.map((one) => {
            const status = statusOf(one.statusId)
            const assignee = one.assigneeId === null ? undefined : directory.person.get(one.assigneeId)
            const who = one.assigneeId === null ? 'No one' : (assignee?.name ?? 'Not shown to you')
            return (
              <li key={one.id}>
                <button
                  type="button"
                  className="mark-btn"
                  title={status?.name}
                  aria-label={`Status of ${one.title}: ${status?.name}`}
                  aria-haspopup="menu"
                  onClick={(e) => openMenu('status', one.id, e.currentTarget)}
                >
                  {status && <StatusMark {...status} part={partOf(statuses, status.id)} />}
                </button>
                <button type="button" className={`subs-open ui-trunc ${isFinished(one.statusId) ? 'faint' : ''}`} onClick={() => onOpen(one.id)}>
                  {one.title}
                </button>
                <Due date={one.dueDate} today={today} finished={isFinished(one.statusId)} />
                <button
                  type="button"
                  className="person-btn"
                  title={who}
                  aria-label={`Assignee of ${one.title}: ${who}`}
                  aria-haspopup="menu"
                  onClick={(e) => openMenu('assign', one.id, e.currentTarget)}
                >
                  <AssigneeMark person={assignee ?? (one.assigneeId === null ? undefined : { name: who, photo: null })} />
                </button>
              </li>
            )
          })}
        </ol>
      )}
      {subtasks.length === 0 && !adding && (
        <p className="none">{why ? 'No subtasks' : 'Break this down and give the parts to anyone on the project.'}</p>
      )}
      {adding && !why && (
        <div
          className="subs-add"
          ref={(el) => {
            // Once, when it appears.
            if (el && !el.dataset.ready) {
              el.dataset.ready = 'true'
              el.querySelector('input')?.focus()
            }
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
            const field = e.currentTarget.querySelector('input')
            if (field?.value) return toast('Add this subtask, or empty the field first'), e.preventDefault()
            e.preventDefault()
            setAdding(false)
          }}
        >
          <AddRow
            label="Title of the subtask"
            placeholder="What is one part of it?"
            button="Add"
            onAdd={(title) => createTask(actor, { projectId: task.projectId, parentId: task.id, title })}
          />
        </div>
      )}
    </section>
  )
}
