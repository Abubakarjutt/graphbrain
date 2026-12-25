import type { Role } from '@graphbrain/domain'
import { Button, Dialog, Select, useToast } from '@graphbrain/ui'
import { useState } from 'react'
import { useDataClient } from '../data/client'
import { plural, ROLE_HELP, ROLE_NAMES, ROLES, useCompany } from '../lib/company'
import type { Directory, Person } from '../lib/directory'
import { problemText } from '../lib/problem'
import { FormProblem } from './AuthPage'
import { OnlineOnly } from './OnlineOnly'

type Props = { person: Person; directory: Directory; onClose: () => void }
const NEEDS = "You're offline. This needs a connection."

/** Runs something on the server while a dialog waits for it. */
function useRequest() {
  const { api } = useDataClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  return {
    busy,
    problem,
    async run(method: 'PATCH' | 'POST', path: string, body: unknown, done: () => void) {
      if (busy) return
      setBusy(true)
      setProblem(null)
      try {
        await api.request(method, path, body)
        done()
      } catch (error) {
        setProblem(problemText(error))
        setBusy(false)
      }
    },
  }
}

export const ChangeRoleDialog = ({ open, ...props }: Props & { open: boolean }) =>
  open ? <OpenChangeRole {...props} /> : null

function OpenChangeRole({ person, directory, onClose }: Props) {
  const company = useCompany()
  const toast = useToast()
  const { busy, problem, run } = useRequest()
  const [role, setRole] = useState<Role>(person.role)
  const last =
    person.role === 'admin' &&
    directory.people.filter((p) => p.role === 'admin' && p.status === 'active').length < 2
  const cancel = (
    <Button variant="quiet" onClick={onClose}>
      Cancel
    </Button>
  )
  if (last) {
    return (
      <Dialog open title="Change role" onClose={onClose} footer={cancel}>
        <p>{person.name} is the only admin. Make someone else an admin first.</p>
      </Dialog>
    )
  }
  return (
    <Dialog
      open
      title="Change role"
      onClose={onClose}
      onSubmit={() => {
        if (role === person.role) return onClose()
        void run('PATCH', `/orgs/${company.id}/members/${person.id}/role`, { role }, () => {
          onClose()
          toast(`${person.name} is now ${ROLE_NAMES[role]}`)
        })
      }}
      footer={
        <>
          {cancel}
          <OnlineOnly reason={NEEDS}>
            <Button type="submit" variant="primary" busy={busy}>
              Change role
            </Button>
          </OnlineOnly>
        </>
      }
    >
      <p>
        Choose what {person.name} can do in {company.name}.
      </p>
      <FormProblem>{problem}</FormProblem>
      <Select label="Role" help={ROLE_HELP[role]} value={role} onChange={(e) => setRole(e.target.value as Role)}>
        {ROLES.map((one) => (
          <option key={one} value={one}>
            {ROLE_NAMES[one]}
          </option>
        ))}
      </Select>
    </Dialog>
  )
}

export const DeactivateDialog = ({ open, ...props }: Props & { open: boolean; onDone: () => void }) =>
  open ? <OpenDeactivate {...props} /> : null

function OpenDeactivate({ person, directory, onClose, onDone }: Props & { onDone: () => void }) {
  const company = useCompany()
  const toast = useToast()
  const { busy, problem, run } = useRequest()
  const reports = directory.people.filter((p) => p.managerId === person.id && p.status === 'active').length
  return (
    <Dialog
      open
      title={`Deactivate ${person.name}?`}
      onClose={onClose}
      onSubmit={() =>
        void run('POST', `/orgs/${company.id}/members/${person.id}/deactivate`, undefined, () => {
          onClose()
          onDone()
          toast(`${person.name} deactivated`)
        })
      }
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Keep active
          </Button>
          <OnlineOnly reason={NEEDS}>
            <Button type="submit" variant="danger" busy={busy}>
              Deactivate
            </Button>
          </OnlineOnly>
        </>
      }
    >
      <p>
        They lose access to {company.name}, and its data is removed from their devices at the next sync. Their name stays
        in the history.
        {reports > 0 &&
          ` ${plural(reports, 'person', 'people')} will still show them as line manager until you change it.`}
      </p>
      <FormProblem>{problem}</FormProblem>
    </Dialog>
  )
}
