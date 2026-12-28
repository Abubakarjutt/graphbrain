import { canManageProject, type Actor as Rights } from '@graphbrain/domain'
import { Button, Dialog, Input, Select, TextArea } from '@graphbrain/ui'
import { useMemo, useRef, useState } from 'react'
import type { Outcome } from '../../data/actions'
import { createTask } from '../../data/tasks'
import { useCompany } from '../../lib/company'
import { useActor, useDirectory } from '../../lib/directory'
import { useProjectPeople, useStatuses, type Project } from '../../lib/projects'
import { FormProblem } from '../AuthPage'

/** Works offline. `projects` are those that this person can add tasks to. */
export function NewTaskDialog({
  projects,
  projectId: first,
  forMe = false,
  onClose,
  onCreated,
}: {
  projects: readonly Project[]
  projectId?: string
  /** Assigned to me unless something else is chosen. */
  forMe?: boolean
  onClose: () => void
  onCreated: (id: string, project: Project) => void
}) {
  const { role, managesProjects, membershipId: me } = useCompany()
  const actor = useActor()
  const directory = useDirectory()
  const [projectId, setProjectId] = useState(first ?? projects[0]!.id)
  const project = projects.find(({ id }) => id === projectId) ?? projects[0]!
  const statuses = useStatuses(project.id)
  const people = useProjectPeople(project.id, directory)
  const [title, setTitle] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [who, setWho] = useState(forMe ? me : '')
  const [dueDate, setDueDate] = useState('')
  const [refused, setRefused] = useState<Extract<Outcome, { ok: false }> | null>(null)
  const titleField = useRef<HTMLTextAreaElement>(null)
  const saving = useRef(false)

  const rights: Rights = {
    ...{ orgRole: role, canManageProjects: managesProjects === 1, projectRole: project.role, membershipId: me },
  }
  const manages = canManageProject(rights)
  const choices = useMemo(() => {
    const active = people?.map(({ person }) => person).filter((person) => person.status === 'active') ?? []
    return [...active.filter((person) => person.id === me), ...(manages ? active.filter((person) => person.id !== me) : [])]
  }, [people, me, manages])
  const assignee = choices.some(({ id }) => id === who) ? who : ''
  const statusId = statuses?.some(({ id }) => id === status) ? status! : undefined

  async function create() {
    if (saving.current) return
    saving.current = true
    const outcome = await createTask(actor, {
      ...{ projectId: project.id, title, statusId, assigneeId: assignee || null, dueDate: dueDate || null },
    })
    saving.current = false
    if (outcome.ok) {
      onClose()
      return onCreated(outcome.id, project)
    }
    setRefused(outcome)
    if (outcome.field === 'title') titleField.current?.focus()
  }

  return (
    <Dialog
      open
      title="New task"
      initialFocus={titleField}
      onClose={onClose}
      onSubmit={() => void create()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Create task
          </Button>
        </>
      }
    >
      <FormProblem>{refused && !refused.field && refused.message}</FormProblem>
      <TextArea
        ref={titleField}
        label="Title"
        rows={2}
        placeholder="What has to be done?"
        value={title}
        error={refused?.field === 'title' ? refused.message : undefined}
        onChange={(e) => {
          setTitle(e.target.value.replace(/\s*\n\s*/g, ' '))
          setRefused(null)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          void create()
        }}
      />
      <div className="two">
        <Select label="Project" value={project.id} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          label="Status"
          value={statusId ?? statuses?.find(({ category }) => category === 'not_started')?.id}
          onChange={(e) => setStatus(e.target.value)}
        >
          {statuses?.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          label="Assignee"
          value={assignee}
          help={manages ? undefined : 'A project manager can give it to others.'}
          onChange={(e) => setWho(e.target.value)}
        >
          <option value="">No one</option>
          {choices.map(({ id, name }) => (
            <option key={id} value={id}>
              {id === me ? `${name} (you)` : name}
            </option>
          ))}
        </Select>
        <Input label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
      </div>
    </Dialog>
  )
}

/** Those that are not archived, and that I am on. `also` is the one that is open, which an admin may not be on. */
export const projectsForTasks = (projects: readonly Project[] | undefined, also?: string) =>
  projects?.filter((one) => one.archivedAt === null && (one.role !== null || one.id === also)) ?? []
