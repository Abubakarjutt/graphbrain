import { can } from '@graphbrain/domain'
import { Icon, IconButton, type IconName } from '@graphbrain/ui'
import { createContext, use, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router'
import { CompanyContext, companyPath, useCompanies, useCompaniesComplete, type Company } from '../lib/company'
import { useOldPhotoCleanup } from '../lib/oldPhoto'
import { useOffline } from '../lib/online'
import { mayCreateProject, projectPath, toProject, useProjects } from '../lib/projects'
import { lastCompany, useSingleKeys } from '../lib/settings'
import { useShortcuts } from '../lib/shortcuts'
import { useTheme } from '../lib/theme'
import { FirstSync } from '../routes/Start'
import { Splash } from './AuthPage'
import { Brand } from './Brand'
import { CommandPalette, type Command } from './CommandPalette'
import { CompanySwitcher } from './CompanySwitcher'
import { Notices } from './Notices'
import { PersonAvatar } from './PersonAvatar'
import { Swatch } from './project/Marks'
import { NewProjectContext, NewProjectDialog } from './project/NewProjectDialog'
import { isMac, ShortcutsDialog } from './ShortcutsDialog'
import { useSignOut } from './SignOut'
import { SyncBadge } from './SyncBadge'
import { ThemeToggle } from './ThemeToggle'

type Place = { label: string; icon: IconName; page: string }

/** At the top of the sidebar: what is mine. The Inbox goes here. */
const MINE: Place[] = [
  { label: 'Home', icon: 'home', page: '' },
  { label: 'My tasks', icon: 'mine', page: '/my-tasks' },
]
const ALL_PROJECTS: Place = { label: 'All projects', icon: 'archive', page: '/projects' }
/** Below the projects. */
const companyPlaces = (company: Company): Place[] => [
  { label: 'People', icon: 'people', page: '/people' },
  { label: 'Departments', icon: 'tree', page: '/departments' },
  ...(can(company.role, 'org.editSettings')
    ? [{ label: 'Settings', icon: 'gear' as const, page: '/settings' }]
    : []),
]

/** What the People page does when it is opened with `state: { asked }`. */
export type AskedOfPeople = 'invite' | 'filter'
export const INVITING_NEEDS = "You're offline. Invitations are sent by email, so they need a connection."
/** Until the projects are read, there is nothing to create one in. */
export const PROJECTS_LOADING = 'Projects are still loading.'

const MenuContext = createContext<() => void>(() => {})

/** `/c/:slug`: the company in the address, with the sidebar and the page in it. */
export function CompanyRoute() {
  const { slug } = useParams()
  const companies = useCompanies()
  const complete = useCompaniesComplete()
  const company = companies?.find((one) => one.slug === slug)
  useEffect(() => {
    if (company) lastCompany.set(company.id)
  }, [company])
  if (!companies) return <Splash />
  if (!company) return complete ? <Navigate to="/" replace /> : <FirstSync />
  return (
    <CompanyContext value={company}>
      {/* Another company starts fresh. */}
      <Shell key={company.id} company={company} />
    </CompanyContext>
  )
}

function Shell({ company }: { company: Company }) {
  const [singleKeys] = useSingleKeys()
  const [open, setOpen] = useState<'palette' | 'shortcuts' | 'project' | null>(null)
  const [menu, setMenu] = useState(false)
  const menuButton = useRef<Element | null>(null)
  const side = useRef<HTMLElement>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const signOut = useSignOut()
  const { other, toggle } = useTheme()

  useEffect(() => setMenu(false), [location])
  useEffect(() => {
    if (!menu) return
    const sidebar = side.current
    menuButton.current = document.activeElement
    sidebar?.querySelector<HTMLElement>('a, button')?.focus()
    return () => {
      // Only from the menu itself: a new page or dialog has its own place for focus.
      const from = menuButton.current
      if (sidebar?.contains(document.activeElement) && from instanceof HTMLElement) from.focus()
    }
  }, [menu])

  useEffect(() => {
    // Not while a dialog is open: it lets no key press through.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!document.querySelector('dialog[open]')) setOpen('palette')
        return
      }
      if (e.key === 'Escape' && menu) {
        e.preventDefault()
        setMenu(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [menu])

  useOldPhotoCleanup(company.userId)
  const offline = useOffline()
  const canInvite = can(company.role, 'people.invite')
  const goAndAsk = (asked: AskedOfPeople) => {
    const page = companyPath(company, '/people')
    const there = location.pathname.startsWith(page)
    void navigate(there ? location.pathname : page, { replace: there, state: { asked } })
  }
  useShortcuts({
    '?': () => setOpen('shortcuts'),
    i: canInvite ? () => goAndAsk('invite') : undefined,
  })

  const projects = useProjects()
  const mine = projects?.filter((one) => one.role !== null && one.archivedAt === null)
  const mayCreate = mayCreateProject(company)
  const newProject = useCallback(() => setOpen('project'), [])
  // Admins see all of the company's there. For others it has only the archived ones to add.
  const showAll = company.role === 'admin' || projects?.some((one) => one.archivedAt !== null)

  const places = [...MINE, ALL_PROJECTS, ...companyPlaces(company)]
  const me = companyPath(company, `/people/${company.membershipId}`)
  const commands: Command[] = [
    ...(canInvite
      ? [
          {
            label: 'Invite people',
            icon: 'plus' as const,
            shortcut: 'I',
            unavailable: offline ? INVITING_NEEDS : undefined,
            run: () => goAndAsk('invite'),
          },
        ]
      : []),
    ...(mayCreate
      ? [{ label: 'New project', icon: 'plus' as const, unavailable: projects ? undefined : PROJECTS_LOADING, run: newProject }]
      : []),
    { label: 'Filter people', icon: 'filter', shortcut: 'F', run: () => goAndAsk('filter') },
    { label: 'Open my profile', icon: 'people', run: () => navigate(me) },
    { label: 'See unsynced changes', icon: 'upload', run: () => navigate(companyPath(company, '/unsynced')) },
    ...(can(company.role, 'audit.read')
      ? [
          {
            label: 'Open the audit log',
            icon: 'shield' as const,
            run: () => navigate(companyPath(company, '/settings/audit')),
          },
        ]
      : []),
    { label: `Switch to ${other} theme`, icon: other === 'dark' ? 'moon' : 'sun', run: toggle },
    { label: 'Keyboard shortcuts', icon: 'help', shortcut: '?', run: () => setOpen('shortcuts') },
    { label: 'Sign out', icon: 'right', run: signOut },
  ]

  return (
    <div className={`app ${menu ? 'app-menu' : ''}`}>
      <nav ref={side} className="side" aria-label="Main">
        <CompanySwitcher />
        <button type="button" className="search" onClick={() => setOpen('palette')}>
          <Icon name="search" />
          <span>Search</span>
          <kbd>{isMac() ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        <div className="side-scroll">
          {MINE.map((place) => (
            <PlaceLink key={place.label} place={place} company={company} />
          ))}
          <div className="side-head">
            <h2 id="side-projects">Projects</h2>
            {mayCreate && (
              <IconButton icon="plus" label="New project" onClick={newProject} unavailable={projects ? undefined : PROJECTS_LOADING} />
            )}
          </div>
          {mine && mine.length > 0 && (
            <ul className="side-projects" aria-labelledby="side-projects">
              {mine.map((one) => (
                <li key={one.id}>
                  <NavLink to={projectPath(company, one)} state={toProject(one)} className="side-row nav">
                    <Swatch colour={one.colour} />
                    <span className="ui-trunc">{one.name}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          )}
          {mine?.length === 0 && <p className="side-none">No projects yet</p>}
          {showAll && <PlaceLink place={ALL_PROJECTS} company={company} />}
          <div className="side-head">
            <h2>Company</h2>
          </div>
          {companyPlaces(company).map((place) => (
            <PlaceLink key={place.label} place={place} company={company} />
          ))}
        </div>
        <SyncBadge />
        <Link to={me} className="side-row" title="Your profile">
          <PersonAvatar name={company.fullName} path={company.photo} />
          <span className="ui-trunc">{company.fullName}</span>
        </Link>
        <div className="side-foot">
          <Brand />
          <IconButton
            icon="help"
            label="Keyboard shortcuts"
            tip={singleKeys ? 'Keyboard shortcuts (?)' : 'Keyboard shortcuts'}
            onClick={() => setOpen('shortcuts')}
          />
          <ThemeToggle />
        </div>
      </nav>
      <div className="shade" onClick={() => setMenu(false)} />
      <MenuContext value={() => setMenu(true)}>
        <NewProjectContext value={newProject}>
          <Outlet />
        </NewProjectContext>
      </MenuContext>
      <CommandPalette
        open={open === 'palette'}
        onClose={() => setOpen(null)}
        commands={commands}
        places={places.map(({ label, icon, page }) => ({
          label: `Go to ${label}`,
          icon,
          run: () => navigate(companyPath(company, page)),
        }))}
      />
      {open === 'project' && projects && <NewProjectDialog projects={projects} onClose={() => setOpen(null)} />}
      <ShortcutsDialog open={open === 'shortcuts'} onClose={() => setOpen(null)} />
    </div>
  )
}

const PlaceLink = ({ place: { label, icon, page }, company }: { place: Place; company: Company }) => (
  <NavLink to={companyPath(company, page)} end={page === ''} className="side-row nav">
    <Icon name={icon} />
    {label}
  </NavLink>
)

/** One page of the shell: its heading, what is beside it, and the page itself. */
export function Page({
  title,
  media,
  before,
  actions,
  panel,
  offlineNote,
  children,
}: {
  title: string
  /** Beside the title: the mark of a project. */
  media?: ReactNode
  /** Before the title: what this page belongs to. */
  before?: ReactNode
  /** To the right of the heading: tabs and buttons. */
  actions?: ReactNode
  /** A SidePanel. */
  panel?: ReactNode
  /** After "You're offline.": what still works here, and what does not. */
  offlineNote?: string
  children: ReactNode
}) {
  const openMenu = use(MenuContext)
  return (
    <div className="main">
      <title>{`${title} · Graphbrain`}</title>
      <main className="view">
        <header className="head">
          <IconButton icon="menu" label="Open menu" className="menu-button" onClick={openMenu} />
          {before}
          <h1>
            {media}
            <span className="ui-trunc">{title}</span>
          </h1>
          {actions}
        </header>
        <Notices offlineNote={offlineNote} />
        {children}
      </main>
      {panel}
    </div>
  )
}
