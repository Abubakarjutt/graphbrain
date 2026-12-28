import {
  canCreateProject,
  canManageProject,
  type Actor as Rights,
  type ProjectRole,
  type StatusCategory,
} from '@graphbrain/domain'
import { createContext, use, useMemo } from 'react'
import { byPosition } from '../data/access'
import { COLOURS, type Colour } from '../data/projects'
import { companyPath, useCompany, type Company } from './company'
import type { Directory, Person } from './directory'
import { useRows } from './rows'

export type Project = {
  id: string
  name: string
  key: string
  colour: Colour
  archivedAt: string | null
  /** Null until it is uploaded. Until then the server can still change its key. */
  createdAt: string | null
  /** My own part in it. Null when I am not on it, which only admins see. */
  role: ProjectRole | null
}

// Two devices can add the same person, so one row for each project is not certain. A manager comes first.
const PROJECTS = `select p.id, p.name, p.key, p.colour, p.archived_at as archivedAt, p.created_at as createdAt,
    (select m.role from project_members m where m.project_id = p.id and m.membership_id = ? order by m.role limit 1) as role
  from projects p where p.org_id = ? order by p.name collate nocase, p.id`

/** All that this person may see, archived ones too, by name. Undefined until read. */
export function useProjects(): readonly Project[] | undefined {
  const { id, membershipId, role } = useCompany()
  const all = useRows<Project>(PROJECTS, [membershipId, id])
  // One that somebody left stays here until the next sync.
  return useMemo(() => all?.filter((one) => role === 'admin' || one.role !== null), [all, role])
}

export const mayCreateProject = ({ role, managesProjects }: Company) =>
  canCreateProject({ orgRole: role, canManageProjects: managesProjects === 1 })

/** Why somebody may not create one. */
export const creatingNeeds = ({ role }: Company) =>
  role === 'guest'
    ? "Guests can't create projects."
    : 'An admin has to give you the permission to manage projects first.'

export const projectPath = (company: Company, project: Pick<Project, 'key'>, page = '') =>
  companyPath(company, `/p/${project.key}${page}`)

/**
 * For the `state` of a link to a project. A key can change after an upload, and until then two
 * projects can have the same one. The id finds the right one either way.
 */
export const toProject = (project: Pick<Project, 'id'>) => ({ projectId: project.id })

/** Of another project that this person can see. The server knows them all, and adds a digit. */
export const ownerOfKey = (projects: readonly Project[], key: string, except?: string) =>
  projects.find((one) => one.key === key && one.id !== except)

export const keyTaken = (key: string, owner: Project) => `${key} is the key of ${owner.name}. Choose another.`

/** What a key field may hold while it is typed. */
export const typedKey = (value: string) =>
  value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6)

/** `key`, or with a digit when it is taken, as the server does it. */
export function freeKey(projects: readonly Project[], key: string): string {
  for (let n = 1; n < 100; n += 1) {
    const one = n === 1 ? key : `${key.slice(0, 6 - String(n).length)}${n}`
    if (!ownerOfKey(projects, one)) return one
  }
  return key
}

export const COLOUR_NAMES: Record<Colour, string> = {
  stone: 'Stone',
  amber: 'Amber',
  brick: 'Brick',
  rose: 'Rose',
  plum: 'Plum',
  sky: 'Sky',
  teal: 'Teal',
  sage: 'Sage',
}

/** The one used least, so that things next to each other look different. Grey is left for the person to choose. */
export function freshColour(used: readonly { colour: Colour }[]): Colour {
  const count = (colour: Colour) => used.filter((one) => one.colour === colour).length
  return COLOURS.slice(1).reduce((best, one) => (count(one) < count(best) ? one : best))
}

export const colourOf = (colour: Colour) => ({ '--c': `var(--c-${colour})` }) as React.CSSProperties

// The project that is open --------------------------------------------------------------

export type OpenProjectInfo = {
  project: Project
  /** All that this person may see. Read already, so a key can be compared with theirs. */
  projects: readonly Project[]
  /** For the rules in packages/domain, such as `taskRights`. */
  rights: Rights
  /** May change its settings, people, statuses and labels, and use its bin. */
  manages: boolean
  /** Nothing in it can change. */
  archived: boolean
  /** An address in this project: '/settings', '/<task id>'. */
  path: (page?: string) => string
}

export const ProjectContext = createContext<OpenProjectInfo | null>(null)

/** The project in the address. Only below ProjectRoute, which waits until its content is on this device. */
export function useProject(): OpenProjectInfo {
  const open = use(ProjectContext)
  if (!open) throw new Error('No project is open here.')
  return open
}

export function openInfo(company: Company, project: Project, projects: readonly Project[]): OpenProjectInfo {
  const rights: Rights = {
    orgRole: company.role,
    canManageProjects: company.managesProjects === 1,
    projectRole: project.role,
    membershipId: company.membershipId,
  }
  return {
    project,
    projects,
    rights,
    manages: canManageProject(rights),
    archived: project.archivedAt !== null,
    path: (page = '') => projectPath(company, project, page),
  }
}

export type Status = { id: string; name: string; category: StatusCategory; colour: Colour; position: string }
const STATUSES = 'select id, name, category, colour, position from project_statuses where project_id = ? order by id'

/** In the order of the columns. */
export function useStatuses(projectId: string): Status[] | undefined {
  const rows = useRows<Status>(STATUSES, [projectId])
  return useMemo(() => rows && [...rows].sort(byPosition), [rows])
}

/** How full the mark of a status in progress is: the further to the right, the fuller. */
export function partOf(statuses: readonly Status[], id: string): number {
  const between = statuses.filter(({ category }) => category === 'in_progress')
  return (between.findIndex((one) => one.id === id) + 1) / (between.length + 1)
}

export type Label = { id: string; name: string; colour: Colour }
/** By name. */
export const useLabels = (projectId: string) =>
  useRows<Label>('select id, name, colour from project_labels where project_id = ? order by name collate nocase, id', [
    projectId,
  ])

type MemberRow = { id: string; membershipId: string; role: ProjectRole }
export type ProjectPerson = {
  person: Person
  role: ProjectRole
  /** Counts as a manager: is active and has the permission. */
  manages: boolean
}

/** Whether somebody could be a manager, whatever they are now. */
export const mayBeManager = (person: Person) =>
  person.status === 'active' && canCreateProject({ orgRole: person.role, canManageProjects: person.managesProjects })

/** The managers first, then by name. People who are not on this device are left out. */
export function useProjectPeople(projectId: string, directory: Directory | undefined): ProjectPerson[] | undefined {
  const rows = useRows<MemberRow>(
    `select id, membership_id as membershipId, role from project_members where project_id = ? order by role, id`,
    [projectId],
  )
  return useMemo(() => {
    if (!rows || !directory) return undefined
    const found = new Map<string, ProjectPerson>()
    for (const { membershipId, role } of rows) {
      const person = directory.person.get(membershipId)
      if (!person || found.has(membershipId)) continue
      found.set(membershipId, { person, role, manages: role === 'manager' && mayBeManager(person) })
    }
    return [...found.values()].sort(
      (a, b) =>
        Number(b.role === 'manager') - Number(a.role === 'manager') || a.person.name.localeCompare(b.person.name),
    )
  }, [rows, directory])
}
