import { can } from '@graphbrain/domain'
import {
  Button,
  Dialog,
  Icon,
  Input,
  Select,
  SidePanel,
  useToast,
  type SidePanelHandle,
} from '@graphbrain/ui'
import { useMemo, useRef, useState, type Ref } from 'react'
import { useNavigate } from 'react-router'
import {
  addToDepartment,
  archiveDepartment,
  createDepartment,
  moveDepartment,
  removeFromDepartment,
  renameDepartment,
  setLead,
  type Outcome,
} from '../data/actions'
import { companyPath, plural, useCompany } from '../lib/company'
import { byName, NOT_SHOWN, useActor, withBelow, type Department, type Directory } from '../lib/directory'
import { savedText, useDraft, useEditFocus } from '../lib/draft'
import { useOffline } from '../lib/online'
import { AboutChanges } from './ChangeLists'
import { PeopleButtons } from './PersonPanel'
import { PersonAvatar } from './PersonAvatar'

const parentName = (department: Department) =>
  department.path.at(-1) ?? (department.storedParentId ? NOT_SHOWN : 'Top level')

/** One department: who leads it, what it is in, who is in it. Editing works offline. */
export function DepartmentPanel({
  ref,
  department,
  directory,
  editing,
  onEdit,
  onEdited,
  onAddInside,
  onOpen,
  onClose,
  returnFocus,
}: {
  ref?: Ref<SidePanelHandle>
  department: Department
  directory: Directory
  editing: boolean
  onEdit: () => void
  onEdited: () => void
  onAddInside: () => void
  /** Another department, from a link in here. */
  onOpen: (id: string) => void
  onClose: () => void
  returnFocus: () => void
}) {
  const company = useCompany()
  const actor = useActor()
  const navigate = useNavigate()
  const offline = useOffline()
  const toast = useToast()
  const structure = can(company.role, 'org.editStructure')
  const editButton = useRef<HTMLButtonElement>(null)
  const adding = useRef<HTMLSelectElement>(null)
  const [archiving, setArchiving] = useState<string | null>(null)
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null)
  const { id } = department

  const { draft, errors, set, save } = useDraft(editing ? id : null, () => ({
    name: department.name,
    parent: department.storedParentId ?? '',
    lead: department.leadId ?? '',
  }))
  useEditFocus(
    editing,
    () => document.querySelector('.ui-panel form input'),
    () => editButton.current,
  )

  const inside = useMemo(
    () => directory.departments.filter((one) => one.parentId === id).sort(byName),
    [directory.departments, id],
  )
  const active = useMemo(() => directory.people.filter((p) => p.status === 'active').sort(byName), [directory.people])
  const parents = useMemo(() => {
    const below = withBelow(id, directory.departments, (one) => directory.department.get(one)?.parentId)
    return directory.departments.filter((one) => !below.has(one.id))
  }, [directory, id])
  const lead = directory.person.get(department.leadId ?? '')
  const openPerson = (person: string) => void navigate(companyPath(company, `/people/${person}`))

  async function submit() {
    const changed = await save({
      name: (name) => renameDepartment(actor, { id, name }),
      parent: (parent) => moveDepartment(actor, { id, parentId: parent || null }),
      lead: (person) => setLead(actor, { id, membershipId: person || null }),
    })
    if (changed === null) return
    onEdited()
    toast(savedText(changed, offline))
  }

  async function run(change: Promise<Outcome>, done: string) {
    setProblem(null)
    const outcome = await change
    if (outcome.ok) toast(done)
    else setProblem({ id, text: outcome.message })
    return outcome.ok
  }

  const footer = editing ? (
    <>
      <Button type="submit" variant="primary" tip="Save (⌘↩)">
        Save
      </Button>
      <Button variant="quiet" onClick={onEdited}>
        Cancel
      </Button>
    </>
  ) : (
    structure && (
      <>
        <Button ref={editButton} icon="pencil" tip="Edit (E)" onClick={onEdit}>
          Edit
        </Button>
        <Button icon="plus" onClick={onAddInside}>
          Add inside
        </Button>
        <Button
          icon="archive"
          unavailable={inside.length > 0 ? 'Move or archive the departments inside it first.' : undefined}
          onClick={() => setArchiving(id)}
        >
          Archive
        </Button>
      </>
    )
  )

  return (
    <SidePanel
      ref={ref}
      label="Department details"
      title={department.name}
      subtitle={department.path.length > 0 ? department.path.join(' / ') : undefined}
      onClose={onClose}
      onEscape={editing ? onEdited : undefined}
      onSubmit={editing ? () => void submit() : undefined}
      returnFocus={returnFocus}
      footer={footer}
    >
      {problem?.id === id && (
        <div className="panel-note panel-note-bad" role="alert">
          <Icon name="alert" />
          <span>{problem.text}</span>
        </div>
      )}
      {draft ? (
        <>
          <Input
            label="Name"
            autoComplete="off"
            value={draft.name}
            error={errors.name}
            onChange={(e) => set('name', e.target.value)}
          />
          <Select
            label="Inside"
            help="Departments that are inside this one aren't listed."
            value={draft.parent}
            error={errors.parent}
            onChange={(e) => set('parent', e.target.value)}
          >
            <option value="">Top level</option>
            {/* An archived one, until another is chosen. */}
            {draft.parent && !parents.some((one) => one.id === draft.parent) && (
              <option value={draft.parent}>An archived department</option>
            )}
            {parents.map((one) => (
              <option key={one.id} value={one.id}>
                {one.label}
              </option>
            ))}
          </Select>
          <Select label="Lead" value={draft.lead} error={errors.lead} onChange={(e) => set('lead', e.target.value)}>
            <option value="">No one</option>
            {draft.lead && !active.some((p) => p.id === draft.lead) && (
              <option value={draft.lead}>{department.leadName}</option>
            )}
            {active.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </>
      ) : (
        <>
          <AboutChanges
            pending={department.pending}
            refusals={directory.refusals}
            about={(change) => change.departmentId === id}
          />
          <dl className="facts">
            <dt>Lead</dt>
            <dd>
              {lead ? (
                <button type="button" className="person-link" onClick={() => openPerson(lead.id)}>
                  <PersonAvatar name={lead.name} path={lead.photo} />
                  <span className="ui-trunc">{lead.name}</span>
                </button>
              ) : (
                (department.leadName ?? 'No one')
              )}
            </dd>
            <dt>Inside</dt>
            <dd>
              {department.parentId ? (
                <button type="button" className="tag" onClick={() => onOpen(department.parentId!)}>
                  {parentName(department)}
                </button>
              ) : (
                parentName(department)
              )}
            </dd>
          </dl>
          {inside.length > 0 && (
            <>
              <h3 className="panel-heading">{plural(inside.length, 'department')} inside</h3>
              <ul className="people">
                {inside.map((one) => (
                  <li key={one.id}>
                    <button type="button" className="people-open" onClick={() => onOpen(one.id)}>
                      <Icon name="tree" />
                      <span className="people-name ui-trunc">{one.name}</span>
                      <span className="people-title ui-trunc">{plural(one.people.length, 'person', 'people')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3 className="panel-heading">{plural(department.people.length, 'person', 'people')}</h3>
          {department.people.length === 0 && <p className="faint">No one is in this department yet.</p>}
          <PeopleButtons
            people={department.people}
            onOpen={openPerson}
            onRemove={
              structure
                ? (person) => {
                    adding.current?.focus() // the button that was pressed goes away
                    void run(
                      removeFromDepartment(actor, { departmentId: id, membershipId: person.id }),
                      `${person.name} removed`,
                    )
                  }
                : undefined
            }
          />
          {structure && (
            <div className="panel-add">
              <Select
                ref={adding}
                label="Add a person"
                value=""
                onChange={(e) => {
                  const person = directory.person.get(e.target.value)
                  if (!person) return
                  void run(addToDepartment(actor, { departmentId: id, membershipId: person.id }), `${person.name} added`)
                }}
              >
                <option value="">Choose a person</option>
                {active
                  .filter((p) => !department.people.includes(p))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </div>
          )}
        </>
      )}
      <Dialog
        open={archiving === id}
        title={`Archive ${department.name}?`}
        onClose={() => setArchiving(null)}
        onSubmit={() =>
          void run(archiveDepartment(actor, { id }), `${department.name} archived`).then((ok) => {
            setArchiving(null)
            if (ok) onClose()
          })
        }
        footer={
          <>
            <Button variant="quiet" onClick={() => setArchiving(null)}>
              Keep it
            </Button>
            <Button type="submit" variant="danger">
              Archive
            </Button>
          </>
        }
      >
        <p>
          It is no longer shown or offered anywhere, and it cannot be restored here yet.
          {department.people.length > 0 &&
            ` ${plural(department.people.length, 'person', 'people')} will no longer show it as their department.`}
        </p>
      </Dialog>
    </SidePanel>
  )
}

/** Works offline. `parentId` is where it starts, and can be changed. */
export function NewDepartmentDialog({
  parentId,
  directory,
  onClose,
  onCreated,
}: {
  parentId: string | null
  directory: Directory
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const actor = useActor()
  const offline = useOffline()
  const toast = useToast()
  const [name, setName] = useState('')
  const [parent, setParent] = useState(parentId ?? '')
  const [error, setError] = useState<string>()
  const field = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  async function create() {
    if (saving.current) return
    saving.current = true
    const outcome = await createDepartment(actor, { name, parentId: parent || null })
    saving.current = false
    if (!outcome.ok) {
      setError(outcome.message)
      field.current?.focus()
      return
    }
    onCreated(outcome.id)
    toast(savedText(1, offline))
  }
  return (
    <Dialog
      open
      title="New department"
      initialFocus={field}
      onClose={onClose}
      onSubmit={() => void create()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Create department
          </Button>
        </>
      }
    >
      <Input
        ref={field}
        label="Name"
        autoComplete="off"
        value={name}
        error={error}
        onChange={(e) => {
          setName(e.target.value)
          setError(undefined)
        }}
      />
      <Select
        label="Inside"
        value={parent}
        onChange={(e) => {
          setParent(e.target.value)
          setError(undefined)
        }}
      >
        <option value="">Top level</option>
        {directory.departments.map((one) => (
          <option key={one.id} value={one.id}>
            {one.label}
          </option>
        ))}
      </Select>
    </Dialog>
  )
}
