import { StrictMode, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  ListHints,
  Select,
  SidePanel,
  Table,
  TextArea,
  ToastProvider,
  Tree,
  useToast,
  type Column,
  type SidePanelHandle,
  type Sort,
  type TableHandle,
  type TreeNode,
} from '@graphbrain/ui'

// Every component on one page, wired the way the People and Departments screens will be.

type Person = { id: string; name: string; title: string; department: string; manager: string; role: string }
const pick = <T,>(from: T[], i: number) => from[i % from.length]!
const FIRST = ['Ada', 'Bram', 'Calliope', 'Dashiell', 'Evander', 'Fintan', 'Halcyon']
const LAST = ['Abernathy', 'Brightwater', 'Castellane', 'Dunmore', 'Eversong', 'Falconbridge', 'Greaves', 'Holloway', 'Ibarra', 'Jericho', 'Lindqvist']
const PEOPLE: Person[] = Array.from({ length: 300 }, (_, i) => ({
  id: `p${i}`,
  name: `${pick(FIRST, i)} ${pick(LAST, i)} ${i + 1}`,
  title: pick(['Software Engineer', 'Product Designer', 'Account Executive'], i),
  department: pick(['Engineering', 'Design', 'Sales'], i),
  manager: pick(['Temperance Yoo', 'Evander Pskov', 'Solveig Marchbanks'], i),
  role: pick(['Member', 'HR', 'Guest'], i),
}))
const COLUMNS: Column<Person>[] = [
  { key: 'name', header: 'Name', sortable: true, cell: (p) => <b style={{ fontWeight: 550, color: 'var(--text)' }}>{p.name}</b> },
  { key: 'title', header: 'Title', sortable: true, width: { base: '20%', 980: '23%', 800: '26%' }, hideBelow: 640, cell: (p) => p.title },
  { key: 'department', header: 'Department', sortable: true, width: { base: '16%', 980: '18%', 800: '21%', 640: '34%' }, hideBelow: 480, cell: (p) => p.department },
  { key: 'manager', header: 'Reports to', sortable: true, width: { base: '16%', 980: '18%' }, hideBelow: 800, cell: (p) => p.manager },
  { key: 'role', header: 'Role', sortable: true, width: '84px', cell: (p) => p.role },
]
const DEPARTMENTS: TreeNode[] = [
  { id: 'eng', label: 'Engineering', detail: '12 people', children: [{ id: 'plat', label: 'Platform', detail: '4 people' }] },
  { id: 'sales', label: 'Sales', detail: '6 people' },
]
const rowKey = (p: Person) => p.id

declare global {
  interface Window {
    /** Stand for changes that sync brings while the person does something else. */
    setPeople: (change: (all: Person[]) => Person[]) => void
    toast: (text: string) => void
    invite: () => void
  }
}

function People() {
  const toast = useToast()
  const table = useRef<TableHandle>(null)
  const panel = useRef<SidePanelHandle>(null)
  const [people, setPeople] = useState(PEOPLE)
  const [filtered, setFiltered] = useState(false)
  useEffect(() => {
    window.setPeople = setPeople
    window.toast = toast
    window.invite = () => setDialog('invite')
  }, [toast])
  const [sort, setSort] = useState<Sort>({ key: 'name', direction: 'ascending' })
  const [openId, setOpenId] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'invite' | 'deactivate' | 'note' | null>(null)
  const [error, setError] = useState<string>()
  const rows = useMemo(() => {
    const key = sort.key as keyof Person
    const by = new Intl.Collator().compare
    return people.toSorted((a, b) => (sort.direction === 'ascending' ? 1 : -1) * by(a[key], b[key]))
  }, [people, sort])
  const index = rows.findIndex((p) => p.id === openId)
  const open = rows[index]

  return (
    <>
      <div className="bar">
        <h1 style={{ fontSize: 15 }}>People</h1>
        <Button icon="filter" tip="Filter people (F)" active={filtered} onClick={() => setFiltered(!filtered)}>Filter</Button>
        <Button variant="primary" icon="plus" onClick={() => setDialog('invite')}>Invite</Button>
        <Button icon="offline" unavailable="You're offline. Changing a role needs a connection.">Change role</Button>
      </div>
      <div className="main">
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Table
          ref={table}
          label="People"
          columns={COLUMNS}
          rows={rows}
          rowKey={rowKey}
          sort={sort}
          onSort={setSort}
          openId={openId}
          empty={<EmptyState title="No active people">Invite someone to start.</EmptyState>}
          onOpen={setOpenId}
          onEnterOpen={() => panel.current?.focusHeading()}
          onMove={(id) => openId && setOpenId(id)}
        />
        <ListHints>{rows.length} people</ListHints>
        </div>
        {open && (
          <SidePanel
            ref={panel}
            label="Person details"
            title={open.name}
            subtitle={open.title}
            position={`${index + 1} of ${rows.length}`}
            stepLabels={['Previous person', 'Next person']}
            onStep={(by) => setOpenId((rows[index + by] ?? open).id)}
            onClose={() => setOpenId(null)}
            returnFocus={() => table.current?.focusRow()}
            onSubmit={() => toast('Panel saved')}
            footer={
              <>
                <Button icon="pencil" onClick={() => setDialog('note')}>Edit</Button>
                <Button icon="ban" onClick={() => setDialog('deactivate')}>Deactivate</Button>
              </>
            }
          >
            <Input label="Full name" defaultValue={open.name} key={open.id} />
            <Dialog
              open={dialog === 'deactivate'}
              title={`Deactivate ${open?.name}?`}
              onClose={() => setDialog(null)}
              footer={
                <>
                  <Button variant="quiet" onClick={() => setDialog(null)}>Keep active</Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      setDialog(null)
                      setOpenId(null)
                      setPeople(people.filter((p) => p.id !== openId))
                      toast(`${open?.name} deactivated`)
                    }}
                  >
                    Deactivate
                  </Button>
                </>
              }
            >
              <p>They lose access, and the company's data is removed from their devices at the next sync.</p>
            </Dialog>
            <Dialog open={dialog === 'note'} title="Add a note" onClose={() => setDialog(null)} footer={<Button>Done</Button>}>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  toast('Note saved')
                }}
              >
                <Input label="Note" />
              </form>
            </Dialog>
          </SidePanel>
        )}
      </div>
      <Dialog
        open={dialog === 'invite'}
        title="Invite people"
        onClose={() => setDialog(null)}
        onSubmit={() => setError('Enter at least one email address.')}
        footer={
          <>
            <Button variant="quiet" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="primary" type="submit" tip="Send (⌘↩)">Send invitation</Button>
          </>
        }
      >
        <p>They get an email with a link to join Halden Works. The link works for 7 days.</p>
        <TextArea label="Email addresses" help="Separate several addresses with commas or new lines." error={error} rows={2} placeholder="name@company.com, name@company.com" />
        <Select label="Role" help="Can see the directory and edit their own profile.">
          <option>Member</option>
          <option>HR</option>
        </Select>
      </Dialog>
    </>
  )
}

function App() {
  const [page, setPage] = useState('empty')
  const [openId, setOpenId] = useState<string | null>(null)
  const [dark, setDark] = useState(false)
  return (
    <ToastProvider>
      <div className="bar">
        <Button onClick={() => setPage('people')}>Go to people</Button>
        <Button onClick={() => setPage('departments')}>Go to departments</Button>
        <IconButton
          icon={dark ? 'sun' : 'moon'}
          label="Switch theme"
          onClick={() => {
            document.documentElement.dataset.theme = dark ? 'light' : 'dark'
            setDark(!dark)
          }}
        />
      </div>
      {page === 'people' && <People />}
      {page === 'departments' && (
        <Tree label="Departments" nodes={DEPARTMENTS} openId={openId} onOpen={setOpenId} />
      )}
      {page === 'empty' && (
        <EmptyState title="No open invitations" action={<Button>Invite people</Button>}>
          People you invite appear here until they accept. Invitations expire after 7 days.
        </EmptyState>
      )}
    </ToastProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
