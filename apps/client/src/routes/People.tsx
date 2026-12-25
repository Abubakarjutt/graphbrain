import { can, type Role } from '@graphbrain/domain'
import {
  announce,
  Avatar,
  Button,
  EmptyState,
  Icon,
  ListHints,
  Popover,
  Table,
  useToast,
  type Column,
  type SidePanelHandle,
  type Sort,
  type TableHandle,
} from '@graphbrain/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import { PendingMark } from '../components/ChangeLists'
import { InviteDialog } from '../components/InviteDialog'
import { OnlineOnly } from '../components/OnlineOnly'
import { PersonAvatar } from '../components/PersonAvatar'
import { PersonPanel } from '../components/PersonPanel'
import { INVITING_NEEDS, Page, type AskedOfPeople } from '../components/Shell'
import { companyPath, plural, ROLE_NAMES, ROLES, useCompany } from '../lib/company'
import { byName, useDirectory, type Directory, type Person } from '../lib/directory'
import { useArrowsInto, useShortcuts } from '../lib/shortcuts'

type Status = Person['status']
type Filters = { departments: ReadonlySet<string>; roles: ReadonlySet<Role> }
const NONE: Filters = { departments: new Set(), roles: new Set() }
const BY_NAME: Sort = { key: 'name', direction: 'ascending' }

const Faint = ({ children }: { children: string }) => <span className="faint">{children}</span>

const COLUMNS: Column<Person>[] = [
  {
    key: 'name',
    header: 'Name',
    sortable: true,
    cell: (p) => (
      <div className="who">
        {p.status === 'invited' ? <Avatar name={p.name} invited /> : <PersonAvatar name={p.name} path={p.photo} />}
        <b className={`ui-trunc ${p.pending || p.me ? 'who-tight' : ''}`}>{p.name}</b>
        {p.me && <Faint>You</Faint>}
        {p.pending && <PendingMark />}
        {p.status !== 'invited' && <span className="who-mail ui-trunc ui-hide-980">{p.email}</span>}
      </div>
    ),
  },
  {
    key: 'title',
    header: 'Title',
    sortable: true,
    width: { base: '20%', 980: '23%', 800: '26%' },
    hideBelow: 640,
    cell: (p) => p.title || <Faint>Not set</Faint>,
  },
  {
    key: 'department',
    header: 'Department',
    sortable: true,
    width: { base: '16%', 980: '18%', 800: '21%', 640: '34%' },
    hideBelow: 480,
    cell: ({ departments: [first, ...more] }) => (
      <>
        {first?.name ?? 'None'}
        {more.length > 0 && (
          <span className="faint" title={more.map(({ name }) => name).join(', ')}>
            {' '}
            +{more.length}
          </span>
        )}
      </>
    ),
  },
  {
    key: 'manager',
    header: 'Reports to',
    sortable: true,
    width: { base: '16%', 980: '18%' },
    hideBelow: 800,
    cell: (p) => p.managerName ?? <Faint>No one</Faint>,
  },
  { key: 'role', header: 'Role', sortable: true, width: '84px', cell: (p) => ROLE_NAMES[p.role] ?? p.role },
]
const INVITED_COLUMNS: Column<Person>[] = [
  { ...COLUMNS[0]!, header: 'Email' },
  ...COLUMNS.slice(2, 3),
  COLUMNS[4]!,
  {
    key: 'expires',
    header: 'Expires',
    sortable: true,
    width: '124px',
    hideBelow: 640,
    cell: (p) => <span className="status status-invited">{plural(p.daysLeft ?? 0, 'day')} left</span>,
  },
]
const rowKey = (p: Person) => p.id

const { compare } = new Intl.Collator()
/** What is not set goes last. */
const SORTS: Record<string, (p: Person) => string | number | null> = {
  name: (p) => p.name,
  title: (p) => p.title,
  department: (p) => p.departments[0]?.name ?? null,
  manager: (p) => p.managerName,
  role: (p) => ROLES.indexOf(p.role),
  expires: (p) => p.daysLeft,
}

function sorted(people: Person[], { key, direction }: Sort): Person[] {
  const value = SORTS[key]!
  const sign = direction === 'ascending' ? 1 : -1
  return people.toSorted((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1
    const order = typeof x === 'number' ? x - (y as number) : compare(x, y as string)
    return sign * order || byName(a, b)
  })
}

const matches = (p: Person, { departments, roles }: Filters) =>
  (departments.size === 0 || p.departments.some(({ id }) => departments.has(id))) &&
  (roles.size === 0 || roles.has(p.role))

/** `/people` and `/people/:personId`: the list, and one person beside it. */
export function People() {
  const company = useCompany()
  const { personId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const toast = useToast()
  const directory = useDirectory()
  const table = useRef<TableHandle>(null)
  const panel = useRef<SidePanelHandle>(null)
  const filterButton = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<Status>('active')
  const [filters, setFilters] = useState<Filters>(NONE)
  const [sort, setSort] = useState<Sort>(BY_NAME)
  const [filtering, setFiltering] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)

  const canInvite = can(company.role, 'people.invite')
  const canEdit = can(company.role, 'org.editStructure')
  const inTab = useMemo(() => directory?.people.filter((p) => p.status === tab) ?? [], [directory, tab])
  const rows = useMemo(() => sorted(inTab.filter((p) => matches(p, filters)), sort), [inTab, filters, sort])

  // Somebody opened from elsewhere is shown in the list, whatever was chosen before.
  const open = personId === undefined ? undefined : directory?.person.get(personId)
  const [shown, setShown] = useState<string | null>(null)
  if ((open?.id ?? null) !== shown) {
    setShown(open?.id ?? null)
    if (open && !rows.includes(open)) {
      if (open.status !== tab) setTab(open.status)
      if (!matches(open, filters)) setFilters(NONE)
    }
  }

  const show = (id: string) => {
    if (id === personId) return
    setEditing(null)
    void navigate(companyPath(company, `/people/${id}`), { replace: personId !== undefined })
  }
  const close = () => {
    setEditing(null)
    if (personId !== undefined) void navigate(companyPath(company, '/people'))
  }
  const filter = (next: Filters) => {
    close()
    setFilters(next)
    announce(plural(inTab.filter((p) => matches(p, next)).length, 'person', 'people'))
  }
  const focusFilter = () => filterButton.current?.querySelector('button')?.focus()
  const clear = () => {
    filter(NONE)
    focusFilter()
  }
  const edit = () => {
    if (open?.status === 'active' && (open.me || canEdit)) setEditing(open.id)
  }

  useShortcuts({ f: () => setFiltering(true), e: editing ? undefined : edit })
  useArrowsInto(() => table.current?.focusRow())
  const openId = open?.id
  useEffect(() => {
    if (openId && document.activeElement === document.body) table.current?.focusRow(openId)
  }, [openId])

  const asked = (location.state as { asked?: AskedOfPeople } | null)?.asked
  useEffect(() => {
    if (!asked) return
    if (asked === 'filter') setFiltering(true)
    else if (canInvite) setInviting(true)
    void navigate(location.pathname, { replace: true, state: null })
  }, [asked, canInvite, navigate, location.pathname])

  const on = filters.departments.size + filters.roles.size
  const at = open ? rows.indexOf(open) : -1
  const tabs: [Status, string][] = [
    ['active', 'Active'],
    ...(canInvite ? [['invited', 'Invited'] as [Status, string]] : []),
    ['deactivated', 'Deactivated'],
  ]
  const needs = [
    canInvite && 'inviting',
    can(company.role, 'people.changeRole') && 'changing roles',
    can(company.role, 'people.deactivate') && 'deactivating',
  ].filter((one) => one !== false)

  return (
    <Page
      title="People"
      offlineNote={
        canEdit
          ? `Keep editing and your changes upload later. ${listOf(needs)} need a connection.`
          : 'You can still browse people and edit your own profile.'
      }
      actions={
        <>
          <div className="tabs" role="group" aria-label="Show">
            {tabs.map(([status, label]) => (
              <button
                key={status}
                type="button"
                className="tab"
                aria-pressed={tab === status}
                onClick={() => {
                  close()
                  setTab(status)
                  setSort(BY_NAME)
                }}
              >
                {label} <i>{directory?.people.filter((p) => p.status === status).length}</i>
              </button>
            ))}
          </div>
          <div className="grow" />
          <div ref={filterButton}>
            <Button
              icon="filter"
              tip="Filter people (F)"
              active={on > 0}
              aria-label={on ? `Filter, ${on} on` : 'Filter'}
              aria-haspopup="dialog"
              aria-expanded={filtering}
              onClick={() => setFiltering(!filtering)}
            >
              Filter
            </Button>
          </div>
          {canInvite && (
            <OnlineOnly reason={INVITING_NEEDS}>
              <Button
                variant="primary"
                icon="plus"
                aria-label="Invite people"
                tip="Invite people (I)"
                onClick={() => setInviting(true)}
              >
                Invite
              </Button>
            </OnlineOnly>
          )}
        </>
      }
      panel={
        open &&
        directory && (
          <PersonPanel
            ref={panel}
            person={open}
            directory={directory}
            position={at < 0 ? undefined : `${at + 1} of ${rows.length}`}
            onStep={(by) => {
              const next = rows[at + by] ?? rows[0]
              if (next) show(next.id)
            }}
            editing={editing === open.id}
            onEdit={edit}
            onEdited={() => setEditing(null)}
            onOpen={(id) => {
              panel.current?.focusHeading() // the link that was pressed goes away
              show(id)
            }}
            onClose={close}
            returnFocus={() => table.current?.focusRow()}
          />
        )
      }
    >
      <Popover
        open={filtering}
        anchor={filterButton}
        alignEnd
        label="Filter people"
        className="filter"
        onClose={() => setFiltering(false)}
      >
        {directory && (
          <FilterChoices
            directory={directory}
            people={inTab}
            filters={filters}
            onChange={filter}
            onDone={() => {
              focusFilter()
              setFiltering(false)
            }}
          />
        )}
      </Popover>
      {on > 0 && directory && (
        <div className="chips">
          {directory.departments
            .filter(({ id }) => filters.departments.has(id))
            .map(({ id, label }) => (
              <Chip
                key={id}
                kind="Department"
                onRemove={() => {
                  filter({ ...filters, departments: without(filters.departments, id) })
                  focusFilter()
                }}
              >
                {label}
              </Chip>
            ))}
          {[...filters.roles].map((role) => (
            <Chip
              key={role}
              kind="Role"
              onRemove={() => {
                filter({ ...filters, roles: without(filters.roles, role) })
                focusFilter()
              }}
            >
              {ROLE_NAMES[role]}
            </Chip>
          ))}
          <Button variant="quiet" className="chips-clear" onClick={clear}>
            Clear all
          </Button>
        </div>
      )}
      {directory && (
        <>
          <Table
            ref={table}
            label="People"
            columns={tab === 'invited' ? INVITED_COLUMNS : COLUMNS}
            rows={rows}
            rowKey={rowKey}
            sort={sort}
            onSort={setSort}
            openId={open?.id ?? null}
            onOpen={show}
            onEnterOpen={() => panel.current?.focusHeading()}
            onMove={(id) => {
              if (open && !editing) show(id)
            }}
            empty={
              on > 0 ? (
                <EmptyState title="No one matches these filters" action={<Button onClick={clear}>Clear filters</Button>}>
                  Remove a filter to see more people.
                </EmptyState>
              ) : tab === 'invited' ? (
                <EmptyState title="No open invitations">
                  People you invite appear here until they accept. Invitations expire after 7 days.
                </EmptyState>
              ) : (
                <EmptyState title={`No ${tab} people`}>
                  People who leave the company are kept here so history still shows their names.
                </EmptyState>
              )
            }
          />
          {rows.length > 0 && (
            <ListHints>
              {tab === 'invited' ? plural(rows.length, 'invitation') : plural(rows.length, 'person', 'people')}
            </ListHints>
          )}
          <InviteDialog
            open={inviting}
            directory={directory}
            onClose={() => setInviting(false)}
            onSent={(sent) => {
              setInviting(false)
              close()
              setFilters(NONE)
              setTab('invited')
              table.current?.focusRow(sent.at(-1)!.id)
              toast(sent.length === 1 ? `Invitation sent to ${sent[0]!.email}` : `${sent.length} invitations sent`)
            }}
          />
        </>
      )}
    </Page>
  )
}

function listOf(words: string[]) {
  const text = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const without = <T,>(set: ReadonlySet<T>, one: T) => new Set([...set].filter((other) => other !== one))
const toggled = <T,>(set: ReadonlySet<T>, one: T) => (set.has(one) ? without(set, one) : new Set([...set, one]))

function Chip({ kind, onRemove, children }: { kind: string; onRemove: () => void; children: string }) {
  return (
    <span className="chip">
      <span>{kind}</span> {children}
      <button type="button" aria-label={`Remove filter ${kind} ${children}`} onClick={onRemove}>
        <Icon name="x" />
      </button>
    </span>
  )
}

function FilterChoices({
  directory,
  people,
  filters,
  onChange,
  onDone,
}: {
  directory: Directory
  people: Person[]
  filters: Filters
  onChange: (next: Filters) => void
  onDone: () => void
}) {
  const choice = (key: string, label: string, checked: boolean, count: number, toggle: () => void) => (
    <label key={key} className="ui-menu-item">
      <input type="checkbox" checked={checked} onChange={toggle} />
      <span className="ui-menu-label ui-trunc">{label}</span>
      <small>{count}</small>
    </label>
  )
  return (
    <>
      {directory.departments.length > 0 && (
        <>
          <fieldset>
            <legend>Department</legend>
            {directory.departments.map(({ id, label }) =>
              choice(
                id,
                label,
                filters.departments.has(id),
                people.filter((p) => p.departments.some((one) => one.id === id)).length,
                () => onChange({ ...filters, departments: toggled(filters.departments, id) }),
              ),
            )}
          </fieldset>
          <hr />
        </>
      )}
      <fieldset>
        <legend>Role</legend>
        {ROLES.map((role) =>
          choice(role, ROLE_NAMES[role], filters.roles.has(role), people.filter((p) => p.role === role).length, () =>
            onChange({ ...filters, roles: toggled(filters.roles, role) }),
          ),
        )}
      </fieldset>
      <div className="filter-foot">
        <Button variant="quiet" onClick={() => onChange(NONE)}>
          Clear
        </Button>
        <Button onClick={onDone}>Done</Button>
      </div>
    </>
  )
}
