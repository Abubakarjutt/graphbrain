import { can } from '@graphbrain/domain'
import {
  Avatar,
  Button,
  Icon,
  IconButton,
  Input,
  Select,
  SidePanel,
  useToast,
  type ButtonProps,
  type SidePanelHandle,
} from '@graphbrain/ui'
import { cloneElement, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react'
import { Link } from 'react-router'
import { addToDepartment, removeFromDepartment, setManager, setTitle, updateProfile, type Outcome } from '../data/actions'
import { useDataClient } from '../data/client'
import { isAbout } from '../lib/changes'
import { companyPath, plural, ROLE_NAMES, useCompany } from '../lib/company'
import { byName, useActor, withBelow, type Directory, type Person } from '../lib/directory'
import { savedText, useDraft, useEditFocus } from '../lib/draft'
import { useNow } from '../lib/now'
import { useOffline } from '../lib/online'
import { problemText } from '../lib/problem'
import { timeIn, timezoneCity, timezoneLabel, timezones } from '../lib/timezones'
import { AboutChanges } from './ChangeLists'
import { ManageProjects } from './ManageProjects'
import { OnlineOnly } from './OnlineOnly'
import { PersonAvatar } from './PersonAvatar'
import { ChangeRoleDialog, DeactivateDialog } from './PersonDialogs'
import { PhotoField } from './PhotoField'

export type PersonPanelProps = {
  ref?: Ref<SidePanelHandle>
  person: Person
  directory: Directory
  /** "3 of 31". */
  position?: string
  onStep: (by: 1 | -1) => void
  editing: boolean
  onEdit: () => void
  onEdited: () => void
  /** Another person, from a link in here. */
  onOpen: (id: string) => void
  onClose: () => void
  returnFocus: () => void
}

const NEEDS = "You're offline. This needs a connection."

/** One person: their details, and what this role may do with them. */
export function PersonPanel(props: PersonPanelProps) {
  const { ref, person, directory, position, onStep, editing, onEdit, onEdited, onOpen, onClose, returnFocus } = props
  const company = useCompany()
  const actor = useActor()
  const { api } = useDataClient()
  const offline = useOffline()
  const toast = useToast()
  const [dialog, setDialog] = useState<{ kind: 'role' | 'deactivate'; id: string } | null>(null)
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null)
  const [busy, setBusy] = useState<'resend' | 'revoke' | null>(null)
  const editButton = useRef<HTMLButtonElement>(null)

  const structure = can(company.role, 'org.editStructure')
  const { draft, errors, set, save } = useDraft(editing ? person.id : null, () => ({
    name: person.name,
    timezone: person.timezone ?? 'UTC',
    title: person.title ?? '',
    manager: person.managerId ?? '',
    departments: person.departments,
  }))
  useEditFocus(
    editing,
    () => document.querySelector('.ui-panel form :is(input:not([type="file"]), select)'),
    () => editButton.current,
  )

  async function submit() {
    if (!draft) return
    const membershipId = person.id
    const changed = await save({
      ...(person.me && {
        name: (fullName) => updateProfile(actor, { fullName }),
        timezone: (timezone) => updateProfile(actor, { timezone }),
      }),
      ...(structure && {
        title: (title) => setTitle(actor, { membershipId, title }),
        manager: (id) => setManager(actor, { membershipId, managerId: id || null }),
        departments: (after, before) =>
          firstRefusal([
            ...missing(after, before).map(({ id }) => () => addToDepartment(actor, { membershipId, departmentId: id })),
            ...missing(before, after).map(
              ({ id }) =>
                () =>
                  removeFromDepartment(actor, { membershipId, departmentId: id }),
            ),
          ]),
      }),
    })
    if (changed === null) return
    onEdited()
    toast(savedText(changed, offline))
  }

  /** Something the server does with an invitation. */
  async function ask(kind: 'resend' | 'revoke') {
    if (busy) return
    setBusy(kind)
    setProblem(null)
    const invitations = `/orgs/${company.id}/invitations`
    let sent = false
    try {
      if (kind === 'resend') {
        const [department] = person.departments
        await api.request('POST', invitations, {
          email: person.email,
          role: person.role,
          ...(department ? { departmentId: department.id } : {}),
        })
        sent = true
        toast(`Invitation sent again to ${person.email}`)
      }
      // Only after the new one went out, so that one of them always works.
      await api.request('DELETE', `${invitations}/${person.id}`)
      if (kind === 'revoke') toast('Invitation revoked')
      onClose()
    } catch (error) {
      const text = problemText(error)
      setProblem({
        id: person.id,
        text: sent ? `The new invitation was sent, but the old one was not revoked. ${text}` : text,
      })
    } finally {
      setBusy(null)
    }
  }

  const invited = person.status === 'invited'
  const active = person.status === 'active'
  const mayDeactivate = active && !person.me && can(company.role, 'people.deactivate')
  const protectedAdmin = person.role === 'admin' && company.role === 'hr'
  const mayChangeRole = active && can(company.role, 'people.changeRole')

  /** HR has these buttons, but not for admins. */
  const adminsOnly = (reason: string, button: ReactElement<ButtonProps>) =>
    protectedAdmin ? (
      cloneElement(button, { unavailable: reason })
    ) : (
      <OnlineOnly reason={NEEDS}>{button}</OnlineOnly>
    )

  let why = ''
  if (invited && protectedAdmin) why = 'Only an admin can change the invitation of an admin.'
  else if (invited && offline) why = 'Sending or revoking an invitation needs a connection.'
  else if (mayDeactivate && protectedAdmin) why = 'Only an admin can deactivate an admin.'
  else if (offline && mayChangeRole && mayDeactivate) {
    why = 'Changing a role and deactivating need a connection. Editing works offline.'
  } else if (offline && mayChangeRole) why = 'Changing a role needs a connection. Editing works offline.'
  else if (offline && mayDeactivate) why = 'Deactivating needs a connection. Editing works offline.'

  let footer: ReactNode = null
  if (editing) {
    footer = (
      <>
        <Button type="submit" variant="primary" tip="Save (⌘↩)">
          Save
        </Button>
        <Button variant="quiet" onClick={onEdited}>
          Cancel
        </Button>
      </>
    )
  } else if (invited || (active && (person.me || structure))) {
    footer = (
      <>
        {why && (
          <div className="panel-why">
            {offline && <Icon name="offline" />}
            <span>{why}</span>
          </div>
        )}
        {invited ? (
          <>
            {adminsOnly(
              why,
              <Button icon="mail" busy={busy === 'resend'} onClick={() => void ask('resend')}>
                Send again
              </Button>,
            )}
            {adminsOnly(
              why,
              <Button icon="ban" busy={busy === 'revoke'} onClick={() => void ask('revoke')}>
                Revoke
              </Button>,
            )}
          </>
        ) : (
          <>
            <Button ref={editButton} icon="pencil" tip="Edit (E)" onClick={onEdit}>
              Edit
            </Button>
            {mayChangeRole && (
              <OnlineOnly reason={NEEDS}>
                <Button icon="shield" onClick={() => setDialog({ kind: 'role', id: person.id })}>
                  Change role
                </Button>
              </OnlineOnly>
            )}
            {mayDeactivate &&
              adminsOnly(
                why,
                <Button icon="ban" onClick={() => setDialog({ kind: 'deactivate', id: person.id })}>
                  Deactivate
                </Button>,
              )}
          </>
        )}
      </>
    )
  }

  const shownDialog = dialog?.id === person.id ? dialog.kind : null
  const dialogProps = { person, directory, onClose: () => setDialog(null) }
  return (
    <SidePanel
      ref={ref}
      label="Person details"
      title={person.name}
      subtitle={invited ? 'Invitation sent' : person.title || 'No title yet'}
      media={
        invited ? <Avatar name={person.name} invited large /> : <PersonAvatar name={person.name} path={person.photo} large />
      }
      position={position}
      stepLabels={['Previous person', 'Next person']}
      onStep={editing ? undefined : onStep}
      onClose={onClose}
      onEscape={editing ? onEdited : undefined}
      onSubmit={editing ? () => void submit() : undefined}
      returnFocus={returnFocus}
      footer={footer}
    >
      {problem?.id === person.id && (
        <div className="panel-note panel-note-bad" role="alert">
          <Icon name="alert" />
          <span>{problem.text}</span>
        </div>
      )}
      {draft ? (
        <>
          {person.me && (
            <>
              <PhotoField person={person} />
              <Input
                label="Full name"
                autoComplete="name"
                value={draft.name}
                error={errors.name}
                onChange={(e) => set('name', e.target.value)}
              />
              <TimezoneSelect value={draft.timezone} error={errors.timezone} onChange={(zone) => set('timezone', zone)} />
            </>
          )}
          {structure && (
            <>
              <Input
                label="Title"
                autoComplete="off"
                value={draft.title}
                error={errors.title}
                onChange={(e) => set('title', e.target.value)}
              />
              <ManagerSelect
                person={person}
                directory={directory}
                value={draft.manager}
                error={errors.manager}
                onChange={(id) => set('manager', id)}
              />
              <DepartmentsField
                directory={directory}
                value={draft.departments}
                error={errors.departments}
                onChange={(departments) => set('departments', departments)}
              />
            </>
          )}
        </>
      ) : (
        <>
          <AboutChanges
            pending={person.pending}
            refusals={directory.refusals}
            about={(change) => isAbout(change, person)}
          />
          <Facts person={person} directory={directory} onOpen={onOpen} />
          {mayChangeRole && <ManageProjects key={person.id} person={person} />}
        </>
      )}
      <ChangeRoleDialog open={shownDialog === 'role'} {...dialogProps} />
      <DeactivateDialog open={shownDialog === 'deactivate'} {...dialogProps} onDone={onClose} />
    </SidePanel>
  )
}

const missing = <T extends { id: string }>(from: T[], in_: T[]) =>
  from.filter(({ id }) => !in_.some((other) => other.id === id))

/** Tries all of them. */
async function firstRefusal(steps: (() => Promise<Outcome>)[]): Promise<Outcome> {
  let result: Outcome = { ok: true, id: '', changed: false }
  for (const step of steps) {
    const outcome = await step()
    if (!result.ok) continue
    if (!outcome.ok || outcome.changed) result = outcome
  }
  return result
}

function Facts({
  person,
  directory,
  onOpen,
}: {
  person: Person
  directory: Directory
  onOpen: (id: string) => void
}) {
  const company = useCompany()
  const toast = useToast()
  const now = useNow()
  const invited = person.status === 'invited'
  const manager = directory.person.get(person.managerId ?? '')
  const reports = useMemo(
    () => directory.people.filter((p) => p.managerId === person.id && p.status === 'active').sort(byName),
    [directory.people, person.id],
  )
  const time = person.timezone && timeIn(person.timezone, new Date(now))
  return (
    <>
      <dl className="facts">
        {!invited && (
          <>
            <dt>Email</dt>
            <dd className="fact-email">
              <span className="ui-trunc" title={person.email}>
                {person.email}
              </span>
              <IconButton
                icon="copy"
                label="Copy email"
                onClick={() =>
                  void navigator.clipboard.writeText(person.email).then(
                    () => toast('Email copied'),
                    () => toast('Copying is not allowed in this browser'),
                  )
                }
              />
            </dd>
          </>
        )}
        <dt>Status</dt>
        <dd>
          <span className={`status status-${person.status}`}>
            {invited
              ? `Invited, ${plural(person.daysLeft ?? 0, 'day')} left`
              : person.status === 'active'
                ? 'Active'
                : 'Deactivated'}
          </span>
        </dd>
        <dt>Role</dt>
        <dd>{ROLE_NAMES[person.role] ?? person.role}</dd>
        <dt>{person.departments.length > 1 ? 'Departments' : 'Department'}</dt>
        <dd>
          {person.departments.length === 0
            ? 'None'
            : person.departments.map(({ id, name }) => (
                <Link key={id} className="tag" to={companyPath(company, `/departments/${id}`)}>
                  {name}
                </Link>
              ))}
        </dd>
        {!invited && (
          <>
            <dt>Reports to</dt>
            <dd>
              {manager ? (
                <button type="button" className="person-link" onClick={() => onOpen(manager.id)}>
                  <PersonAvatar name={manager.name} path={manager.photo} />
                  <span className="ui-trunc">{manager.name}</span>
                </button>
              ) : (
                (person.managerName ?? 'No one')
              )}
            </dd>
            <dt>Local time</dt>
            <dd>
              {time ?? 'Not set'}
              {time && (
                <span className="faint" title={timezoneLabel(person.timezone!)}>
                  {timezoneCity(person.timezone!)}
                </span>
              )}
            </dd>
          </>
        )}
      </dl>
      {reports.length > 0 && (
        <>
          <h3 className="panel-heading">{plural(reports.length, 'direct report')}</h3>
          <PeopleButtons people={reports} onOpen={onOpen} />
        </>
      )}
    </>
  )
}

export function PeopleButtons({
  people,
  onOpen,
  onRemove,
}: {
  people: Person[]
  onOpen: (id: string) => void
  /** Adds a button to take somebody out. */
  onRemove?: (person: Person) => void
}) {
  return (
    <ul className="people">
      {people.map((p) => (
        <li key={p.id}>
          <button type="button" className="people-open" onClick={() => onOpen(p.id)}>
            <PersonAvatar name={p.name} path={p.photo} />
            <span className="people-name ui-trunc">{p.name}</span>
            <span className="people-title ui-trunc">{p.title}</span>
          </button>
          {onRemove && <IconButton icon="x" label={`Remove ${p.name}`} tip="Remove" onClick={() => onRemove(p)} />}
        </li>
      ))}
    </ul>
  )
}

function TimezoneSelect({ value, error, onChange }: { value: string; error?: string; onChange: (zone: string) => void }) {
  const zones = useMemo(() => timezones(value), [value])
  return (
    <Select label="Time zone" value={value} error={error} onChange={(e) => onChange(e.target.value)}>
      {zones.map((zone) => (
        <option key={zone} value={zone}>
          {timezoneLabel(zone)}
        </option>
      ))}
    </Select>
  )
}

function ManagerSelect({
  person,
  directory,
  value,
  error,
  onChange,
}: {
  person: Person
  directory: Directory
  value: string
  error?: string
  onChange: (id: string) => void
}) {
  const people = useMemo(() => {
    const below = withBelow(person.id, directory.people, (id) => directory.person.get(id)?.managerId)
    return directory.people.filter((p) => p.status === 'active' && !below.has(p.id)).sort(byName)
  }, [directory, person.id])
  return (
    <Select
      label="Reports to"
      help={`People who report to ${person.me ? 'you' : person.name.split(' ')[0]} aren't listed.`}
      value={value}
      error={error}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">No one</option>
      {/* Somebody who has left, until another one is chosen. */}
      {value && !people.some(({ id }) => id === value) && <option value={value}>{person.managerName}</option>}
      {people.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </Select>
  )
}

function DepartmentsField({
  directory,
  value,
  error,
  onChange,
}: {
  directory: Directory
  value: Person['departments']
  error?: string
  onChange: (departments: Person['departments']) => void
}) {
  const field = useRef<HTMLSelectElement>(null)
  return (
    <>
      <Select
        ref={field}
        label="Departments"
        value=""
        error={error}
        onChange={(e) => {
          const added = directory.department.get(e.target.value)
          if (added) onChange([...value, { id: added.id, name: added.name }])
        }}
      >
        <option value="">Add a department</option>
        {directory.departments
          .filter(({ id }) => !value.some((one) => one.id === id))
          .map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
      </Select>
      <div className="field-chips">
        {value.length === 0 && <span className="ui-help">Not in a department</span>}
        {value.map(({ id, name }) => (
          <span key={id} className="chip">
            {name}
            <button
              type="button"
              aria-label={`Remove ${name}`}
              onClick={() => {
                onChange(value.filter((one) => one.id !== id))
                field.current?.focus()
              }}
            >
              <Icon name="x" />
            </button>
          </span>
        ))}
      </div>
    </>
  )
}
