import { Button, EmptyState, ListHints, Table, type Column, type TableHandle } from '@graphbrain/ui'
import { useMemo, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { PendingMark } from '../components/ChangeLists'
import { Swatch } from '../components/project/Marks'
import { useNewProject } from '../components/project/NewProjectDialog'
import { Page } from '../components/Shell'
import { useChanges } from '../lib/changes'
import { plural, useCompany } from '../lib/company'
import { dayOf } from '../lib/days'
import { useDirectory, type Directory } from '../lib/directory'
import { creatingNeeds, mayBeManager, mayCreateProject, projectPath, toProject, useProjects, type Project } from '../lib/projects'
import { useRows } from '../lib/rows'
import { useArrowsInto } from '../lib/shortcuts'

type Row = Project & { managers: string; people: number; pending: boolean }
type MemberRow = { id: string; projectId: string; membershipId: string; role: string }
const MEMBERS = `select id, project_id as projectId, membership_id as membershipId, role
  from project_members where org_id = ? order by id`

const name: Column<Row> = {
  key: 'name',
  header: 'Project',
  cell: (p) => (
    <div className="who">
      <Swatch colour={p.colour} />
      <b className="ui-trunc who-tight">{p.name}</b>
      {p.pending && <PendingMark />}
    </div>
  ),
}
const key: Column<Row> = { key: 'key', header: 'Key', width: { base: '96px', 480: '72px' }, cell: (p) => <span className="key">{p.key}</span> }
const managers: Column<Row> = {
  key: 'managers',
  header: 'Managers',
  width: '28%',
  hideBelow: 640,
  cell: (p) => p.managers || <span className="faint">No one</span>,
}
const people: Column<Row> = { key: 'people', header: 'People', width: '84px', hideBelow: 480, className: 'number', cell: (p) => p.people }
const mine: Column<Row> = {
  key: 'mine',
  header: 'Your part',
  width: '120px',
  hideBelow: 800,
  cell: (p) => (p.role ? (p.role === 'manager' ? 'Manager' : 'Member') : <span className="faint">Not on it</span>),
}
const archived: Column<Row> = { key: 'archived', header: 'Archived', width: '120px', hideBelow: 800, cell: (p) => dayOf(p.archivedAt!) }
const ACTIVE = [name, key, managers, people, mine]
const ARCHIVED = [name, key, managers, people, archived]
const keyOf = (p: Row) => p.id

function rowsOf(projects: readonly Project[], links: readonly MemberRow[], directory: Directory, pending: Set<string | undefined>): Row[] {
  return projects.map((one) => {
    const on = links.filter((link) => link.projectId === one.id)
    const names = on.flatMap(({ role, membershipId }) => {
      const person = role === 'manager' && directory.person.get(membershipId)
      return person && mayBeManager(person) ? person.name : []
    })
    return {
      ...one,
      managers: [...new Set(names)].sort().join(', '),
      people: new Set(on.map(({ membershipId }) => membershipId)).size,
      pending: pending.has(one.id),
    }
  })
}

/** Every project this person may see: also those not in the sidebar, which are archived or somebody else's. */
export function Projects() {
  const company = useCompany()
  const projects = useProjects()
  const directory = useDirectory()
  const links = useRows<MemberRow>(MEMBERS, [company.id])
  const { queued } = useChanges()
  const navigate = useNavigate()
  const create = useNewProject()
  const [params, setParams] = useSearchParams()
  const table = useRef<TableHandle>(null)
  const old = params.get('show') === 'archived'
  const mayCreate = mayCreateProject(company)
  const all = useMemo(
    () => projects && links && directory && rowsOf(projects, links, directory, new Set(queued.map(({ aboutId }) => aboutId))),
    [projects, links, directory, queued],
  )
  const rows = useMemo(() => all?.filter((one) => (one.archivedAt !== null) === old), [all, old])
  useArrowsInto(() => table.current?.focusRow())

  const count = (archived: boolean) => projects?.filter((one) => (one.archivedAt !== null) === archived).length
  return (
    <Page
      title="All projects"
      actions={
        <>
          <div className="tabs" role="group" aria-label="Show">
            {[false, true].map((archived) => (
              <button
                key={String(archived)}
                type="button"
                className="tab"
                aria-pressed={archived === old}
                onClick={() => setParams(archived ? { show: 'archived' } : {}, { replace: true })}
              >
                {archived ? 'Archived' : 'Active'} <i>{count(archived)}</i>
              </button>
            ))}
          </div>
          <div className="grow" />
          <Button
            variant="primary"
            icon="plus"
            aria-label="New project"
            unavailable={mayCreate ? undefined : creatingNeeds(company)}
            onClick={create}
          >
            New project
          </Button>
        </>
      }
    >
      {rows && (
        <>
          <Table
            ref={table}
            label={old ? 'Archived projects' : 'Active projects'}
            columns={old ? ARCHIVED : ACTIVE}
            rows={rows}
            rowKey={keyOf}
            onOpen={(id) => {
              const project = rows.find((one) => one.id === id)
              if (project) void navigate(projectPath(company, project), { state: toProject(project) })
            }}
            empty={
              old ? (
                <EmptyState title="Nothing is archived">
                  A project that is finished can be archived. It stays readable here, and can be restored.
                </EmptyState>
              ) : mayCreate ? (
                <EmptyState title="No projects yet" action={<Button onClick={create}>Create the first one</Button>}>
                  A project has its own people, tasks, statuses and labels. Only the people on it, and admins, can see it.
                </EmptyState>
              ) : (
                <EmptyState title="You're not on a project yet">
                  When a project manager adds you to one, it appears here and in the sidebar.
                </EmptyState>
              )
            }
          />
          {rows.length > 0 && <ListHints>{plural(rows.length, 'project')}</ListHints>}
        </>
      )}
    </Page>
  )
}
