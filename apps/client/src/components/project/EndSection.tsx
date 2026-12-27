import { canDeleteProject } from '@graphbrain/domain'
import { Button, Dialog, Input, useToast } from '@graphbrain/ui'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useDataClient } from '../../data/client'
import { companyPath, plural, useCompany } from '../../lib/company'
import { useOffline } from '../../lib/online'
import { problemText } from '../../lib/problem'
import { useProject } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { FormProblem } from '../AuthPage'
import { useArchiving } from './ProjectHead'

/** Archiving, which can be taken back, and deleting, which cannot. */
export function EndSection() {
  const { project, archived } = useProject()
  const company = useCompany()
  const offline = useOffline()
  const archiving = useArchiving()
  const [deleting, setDeleting] = useState(false)
  const why = !canDeleteProject({ orgRole: company.role })
    ? 'Only an admin can delete a project for good.'
    : offline
      ? "You're offline. Deleting a project needs a connection."
      : project.createdAt === null
        ? 'This project is not uploaded yet. Try again when it is.'
        : undefined
  return (
    <>
      <div className="set-end">
        <div>
          <h3>{archived ? 'Restore' : 'Archive'}</h3>
          <p>
            {archived
              ? 'It goes back to the sidebar of its people, and can be changed again.'
              : 'For a project that is finished. Everybody on it can still read it, and it can be restored.'}
          </p>
        </div>
        <Button icon="archive" onClick={archived ? archiving.restore : archiving.ask}>
          {archived ? 'Restore project' : 'Archive project'}
        </Button>
      </div>
      <div className="set-end">
        <div>
          <h3>Delete for good</h3>
          <p>{why ?? 'Removes its tasks, comments, files and history for everybody. This cannot be undone.'}</p>
        </div>
        <Button icon={offline ? 'offline' : 'bin'} unavailable={why} onClick={() => setDeleting(true)}>
          Delete project
        </Button>
      </div>
      {archiving.dialog}
      {deleting && <DeleteDialog onClose={() => setDeleting(false)} />}
    </>
  )
}

function DeleteDialog({ onClose }: { onClose: () => void }) {
  const { project } = useProject()
  const company = useCompany()
  const { api } = useDataClient()
  const offline = useOffline()
  const navigate = useNavigate()
  const toast = useToast()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const tasks = useRows<{ n: number }>('select 1 as id, count(*) as n from tasks where project_id = ?', [project.id])?.[0]?.n
  const same = typed.trim() === project.name.trim()

  async function remove() {
    setBusy(true)
    setProblem(null)
    try {
      await api.request('DELETE', `/orgs/${company.id}/projects/${project.id}`, { confirmName: typed.trim() })
      onClose()
      void navigate(companyPath(company, '/projects'), { replace: true })
      toast(`${project.name} deleted`)
    } catch (error) {
      setProblem(problemText(error))
      setBusy(false)
    }
  }
  if (tasks === undefined) return null // it says how many
  return (
    <Dialog
      open
      title={`Delete ${project.name} for good?`}
      onClose={onClose}
      onSubmit={() => void remove()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Keep it
          </Button>
          <Button
            type="submit"
            variant="danger"
            busy={busy}
            unavailable={
              offline ? "You're offline. This needs a connection." : same ? undefined : 'Type the name of the project first.'
            }
          >
            Delete for good
          </Button>
        </>
      }
    >
      <p>
        {tasks ? `${plural(tasks, 'task')} with ${tasks === 1 ? 'its' : 'their'} comments, files and history` : 'The project'}{' '}
        will be gone for everybody. Nobody can bring this back, not even an admin.
      </p>
      <FormProblem>{problem}</FormProblem>
      <Input
        label={`Type ${project.name} to confirm`}
        autoComplete="off"
        spellCheck={false}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
      />
    </Dialog>
  )
}
