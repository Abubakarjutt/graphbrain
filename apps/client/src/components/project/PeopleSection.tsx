import { Button, Dialog, Icon, IconButton, MenuItem, Popover, Select } from '@graphbrain/ui'
import type { ProjectRole } from '@graphbrain/domain'
import { useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { addProjectMember, removeProjectMember, setMemberRole } from '../../data/projects'
import { companyPath, plural, useCompany } from '../../lib/company'
import { byName, useActor, type Directory, type Person } from '../../lib/directory'
import { mayBeManager, useProject, type ProjectPerson } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { PersonAvatar } from '../PersonAvatar'
import { RowProblem, useRowChanges } from './Inline'

const LAST = 'A project needs at least one manager. Make somebody else a manager first.'

export function PeopleSection({ people, directory }: { people: readonly ProjectPerson[]; directory: Directory }) {
  const { project, archived } = useProject()
  const company = useCompany()
  const actor = useActor()
  const navigate = useNavigate()
  const { run, problemOf } = useRowChanges()
  const [removing, setRemoving] = useState<Person | null>(null)
  const adding = useRef<HTMLSelectElement>(null)
  const others = useMemo(() => {
    const on = new Set(people.map(({ person }) => person.id))
    return directory.people.filter((p) => p.status === 'active' && !on.has(p.id)).sort(byName)
  }, [directory, people])
  const managers = people.filter(({ manages }) => manages).length

  async function remove(person: Person) {
    setRemoving(null)
    adding.current?.focus() // the button that was pressed goes away
    const change = removeProjectMember(actor, { projectId: project.id, membershipId: person.id })
    const gone = await run(person.id, change, person.me ? `You left ${project.name}` : `${person.name} removed`)
    if (gone && person.me && company.role !== 'admin') void navigate(companyPath(company, '/projects'))
  }

  return (
    <>
      {managers === 0 && (
        <div className="panel-note">
          <Icon name="alert" />
          <span>Nobody manages this project. Make somebody a manager, so that work is handed out and people are added.</span>
        </div>
      )}
      <ul className="set-list">
        {people.map((one) => {
          const { person, role, manages } = one
          // A manager who is the last one that still counts cannot be removed or demoted, whether or
          // not they still hold the permission. `manages` is the permission; the others are the rest.
          const last = role === 'manager' && (manages ? managers - 1 : managers) === 0
          return (
            <li key={person.id}>
              <div className="set-row">
                <PersonAvatar name={person.name} path={person.photo} />
                <div className="set-who">
                  <b className="ui-trunc">{person.name}</b>
                  <span className="faint ui-trunc">{person.me ? 'You' : person.role === 'guest' ? 'Guest' : person.title}</span>
                </div>
                {person.status === 'deactivated' ? (
                  <span className="faint">Deactivated</span>
                ) : (
                  role === 'manager' && !manages && <span className="set-warn">Has lost the permission</span>
                )}
                {archived ? (
                  <span className="set-role">{role === 'manager' ? 'Manager' : 'Member'}</span>
                ) : (
                  <>
                    <RoleButton
                      of={one}
                      only={last}
                      onChange={(next) =>
                        void run(
                          person.id,
                          setMemberRole(actor, { projectId: project.id, membershipId: person.id, role: next }),
                          `${person.name} is now a ${next}`,
                        )
                      }
                    />
                    <IconButton
                      icon="x"
                      label={`Remove ${person.name}`}
                      tip={person.me ? 'Leave this project' : 'Remove from this project'}
                      unavailable={last ? LAST : undefined}
                      onClick={() => setRemoving(person)}
                    />
                  </>
                )}
              </div>
              <RowProblem>{problemOf(person.id)}</RowProblem>
            </li>
          )
        })}
      </ul>
      {!archived && (
        <div className="set-below">
          <Select
            ref={adding}
            label="Add a person"
            help={
              others.length === 0
                ? 'Everybody in the company is on this project already.'
                : 'They can see everything in this project from then on, and are told about it.'
            }
            value=""
            onChange={(e) => {
              const person = directory.person.get(e.target.value)
              if (!person) return
              void run('', addProjectMember(actor, { projectId: project.id, membershipId: person.id }), `${person.name} added`)
            }}
          >
            <option value="">Choose a person</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.role === 'guest' ? `${p.name} (guest)` : p.name}
              </option>
            ))}
          </Select>
          <RowProblem>{problemOf('')}</RowProblem>
        </div>
      )}
      {removing && <RemoveDialog person={removing} onClose={() => setRemoving(null)} onRemove={() => void remove(removing)} />}
    </>
  )
}

function RoleButton({
  of: { person, role },
  only,
  onChange,
}: {
  of: ProjectPerson
  only: boolean
  onChange: (role: ProjectRole) => void
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const may = mayBeManager(person)
  const guest = person.role === 'guest'
  const name = role === 'manager' ? 'Manager' : 'Member'
  const choose = (next: ProjectRole) => next !== role && onChange(next)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="set-role set-role-button"
        aria-label={`Role of ${person.name}: ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {name}
        <Icon name="down" />
      </button>
      <Popover open={open} anchor={anchor} alignEnd menu label={`Role of ${person.name}`} onClose={() => setOpen(false)}>
        <MenuItem
          checked={role === 'manager'}
          detail={may ? 'Hands out work, changes settings' : guest ? "Guests can't" : 'Needs the permission'}
          unavailable={
            may || role === 'manager'
              ? undefined
              : guest
                ? "Guests can't manage a project."
                : 'This person needs the permission to manage projects. An admin can give it to them under People.'
          }
          onSelect={() => choose('manager')}
        >
          Manager
        </MenuItem>
        <MenuItem
          checked={role === 'member'}
          detail={only ? 'Is the only manager' : 'Does tasks and discusses them'}
          unavailable={only ? LAST : undefined}
          onSelect={() => choose('member')}
        >
          Member
        </MenuItem>
      </Popover>
    </>
  )
}

function RemoveDialog({ person, onClose, onRemove }: { person: Person; onClose: () => void; onRemove: () => void }) {
  const { project } = useProject()
  const company = useCompany()
  const open = useRows<{ n: number }>(
    `select 1 as id, count(*) as n from tasks t join project_statuses s on s.id = t.status_id
      where t.project_id = ? and t.assignee_membership_id = ? and t.deleted_at is null and s.category <> 'finished'`,
    [project.id, person.id],
  )?.[0]?.n
  const leaving = person.me
  if (open === undefined) return null // it says how many
  return (
    <Dialog
      open
      title={leaving ? `Leave ${project.name}?` : `Remove ${person.name}?`}
      onClose={onClose}
      onSubmit={onRemove}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {leaving ? 'Stay' : 'Keep them'}
          </Button>
          <Button type="submit" variant="danger">
            {leaving ? 'Leave' : 'Remove'}
          </Button>
        </>
      }
    >
      <p>
        {leaving
          ? company.role === 'admin'
            ? 'As an admin you can still open it under All projects.'
            : 'You can no longer see it, and it leaves your devices. Another manager has to add you again.'
          : `They can no longer see ${project.name}, and it leaves their devices at the next sync.`}{' '}
        {open ? `${plural(open, 'unfinished task')} ${open === 1 ? 'becomes' : 'become'} unassigned, and the managers are told.` : ''}{' '}
        Finished tasks and comments keep {leaving ? 'your' : 'their'} name.
      </p>
    </Dialog>
  )
}
