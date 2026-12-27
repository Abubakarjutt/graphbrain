import type { Role } from '@graphbrain/domain'
import { useMemo } from 'react'
import type { Actor } from '../data/actions'
import { useChanges, type Refusal } from './changes'
import { useCompany } from './company'
import { useNow } from './now'
import { useDb, useRows } from './rows'

/** Stands for a row that exists but is not on this device: guests do not get all of them. */
export const NOT_SHOWN = 'Not shown to you'

export type Department = {
  id: string
  name: string
  /** With what it is in, when several have the same name: "Sales / Support". */
  label: string
  /** The closest one above it that is shown. Null at the top. */
  parentId: string | null
  /** As it is stored: this one may be archived, or not on this device. */
  storedParentId: string | null
  /** For people: "Old (archived)", "Not shown to you", "Top level". */
  storedParentName: string
  leadId: string | null
  leadName: string | null
  /** Active people, by name. */
  people: Person[]
  /** Above it, from the top. */
  path: string[]
  pending: boolean
}

export type Person = {
  /** Of the membership, or of the invitation. */
  id: string
  name: string
  email: string
  title: string | null
  role: Role
  status: 'active' | 'deactivated' | 'invited'
  me: boolean
  /** Has the permission. Admins can without it, and guests never. */
  managesProjects: boolean
  photo: string | null
  timezone: string | null
  managerId: string | null
  managerName: string | null
  /** By name, without archived ones. */
  departments: { id: string; name: string }[]
  /** Something about them is saved on this device only. */
  pending: boolean
  daysLeft: number | null
}

export type Directory = {
  people: Person[]
  person: ReadonlyMap<string, Person>
  /** By label, without archived ones. */
  departments: Department[]
  department: ReadonlyMap<string, Department>
  refusals: Refusal[]
}

type MemberRow = {
  id: string
  user_id: string
  name: string
  email: string
  title: string | null
  role: Role
  status: 'active' | 'deactivated'
  managerId: string | null
  managesProjects: number | null
  photo: string | null
  timezone: string | null
}
// Your own name and photo from the profile: the copy on the membership is only made by the
// server, so offline it is the old one.
const MEMBERS = `select m.id, m.user_id, coalesce(p.full_name, m.full_name) as name, m.email, m.title, m.role,
    m.status, m.manager_membership_id as managerId, m.can_manage_projects as managesProjects, coalesce(p.timezone, m.timezone) as timezone,
    case when p.id is null then m.avatar_path else p.avatar_path end as photo
  from memberships m left join profiles p on p.id = m.user_id
  where m.org_id = ? order by m.id`
type DepartmentRow = { id: string; name: string; parent_id: string | null; lead: string | null; archived_at: string | null }
const DEPARTMENTS = `select id, name, parent_id, lead_membership_id as lead, archived_at
  from departments where org_id = ? order by id`
type LinkRow = { id: string; department_id: string; membership_id: string }
const LINKS = 'select id, department_id, membership_id from department_members where org_id = ? order by id'
type InvitationRow = { id: string; email: string; role: Role; department_id: string | null; expires_at: string }
/** Those nobody used or withdrew. They are never deleted, so leave out what has expired. */
export const INVITATIONS = `select id, email, role, department_id, expires_at from invitations
  where org_id = ? and accepted_at is null and revoked_at is null order by expires_at, id`

const DAY = 24 * 60 * 60 * 1000
/** 0 or less when it has expired. Never over the 7 days they get, when this clock is a little behind. */
export const daysLeft = (expiresAt: string, now: number) =>
  Math.min(7, Math.ceil((Date.parse(expiresAt) - now) / DAY))

const { compare } = new Intl.Collator()
export const byName = (a: { name: string }, b: { name: string }) => compare(a.name, b.name)

/** The people and departments of the open company, as far as this person may see them. */
export function useDirectory(): Directory | undefined {
  const { id: orgId, membershipId: me } = useCompany()
  const members = useRows<MemberRow>(MEMBERS, [orgId])
  const departments = useRows<DepartmentRow>(DEPARTMENTS, [orgId])
  const links = useRows<LinkRow>(LINKS, [orgId])
  const invitations = useRows<InvitationRow>(INVITATIONS, [orgId])
  const { queued, refusals } = useChanges()
  const now = useNow()
  const base = useMemo(
    () => members && departments && links && invitations && build(me, members, departments, links, invitations, queued, now),
    [me, members, departments, links, invitations, queued, now],
  )
  return useMemo(() => base && { ...base, refusals }, [base, refusals])
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(key(item))
    if (group) group.push(item)
    else groups.set(key(item), [item])
  }
  return groups
}

export function build(
  me: string,
  members: readonly MemberRow[],
  departmentRows: readonly DepartmentRow[],
  links: readonly LinkRow[],
  invitations: readonly InvitationRow[],
  queued: readonly { membershipId?: string; departmentId?: string; own?: true }[],
  now: number,
): Omit<Directory, 'refusals'> {
  const pendingPeople = new Set(queued.map((change) => (change.own ? me : change.membershipId)))
  const pendingDepartments = new Set(queued.map((change) => change.departmentId))
  const names = new Map(members.map((row) => [row.id, row.name]))
  const rows = new Map(departmentRows.map((row) => [row.id, row]))

  /** The shown ones above, nearest first. */
  function above(row: DepartmentRow): DepartmentRow[] {
    const found: DepartmentRow[] = []
    const seen = new Set<string>()
    for (let id = row.parent_id; id !== null && !seen.has(id); ) {
      // On a loop, which two offline edits can make for a moment. At the top it can be seen.
      if (id === row.id) return []
      seen.add(id)
      const parent = rows.get(id)
      if (!parent) break
      if (!parent.archived_at) found.push(parent)
      id = parent.parent_id
    }
    return found
  }

  function parentName({ parent_id }: DepartmentRow) {
    if (parent_id === null) return 'Top level'
    const parent = rows.get(parent_id)
    return parent ? `${parent.name}${parent.archived_at ? ' (archived)' : ''}` : NOT_SHOWN
  }

  const shown = departmentRows.filter((row) => !row.archived_at)
  const sameName = groupBy(shown, (row) => row.name)
  const departments = shown
    .map((row): Department => {
      const over = above(row)
      const path = over.map((one) => one.name).reverse()
      return {
        id: row.id,
        name: row.name,
        label: sameName.get(row.name)!.length > 1 ? [...path, row.name].join(' / ') : row.name,
        parentId: over[0]?.id ?? null,
        storedParentId: row.parent_id,
        storedParentName: parentName(row),
        leadId: row.lead,
        leadName: row.lead && (names.get(row.lead) ?? NOT_SHOWN),
        people: [],
        path,
        pending: pendingDepartments.has(row.id),
      }
    })
    .sort((a, b) => compare(a.label, b.label))
  const department = new Map(departments.map((one) => [one.id, one]))

  const places = new Map<string, Person['departments']>()
  const linksOf = groupBy(links, (link) => link.department_id)
  for (const { id, name } of departments) {
    for (const membership of new Set(linksOf.get(id)?.map((link) => link.membership_id))) {
      const mine = places.get(membership)
      if (mine) mine.push({ id, name })
      else places.set(membership, [{ id, name }])
    }
  }

  const people = members.map(
    (row): Person => ({
      id: row.id,
      name: row.name,
      email: row.email,
      title: row.title,
      role: row.role,
      status: row.status,
      me: row.id === me,
      managesProjects: row.managesProjects === 1,
      photo: row.photo,
      timezone: row.timezone,
      managerId: row.managerId,
      managerName: row.managerId && (names.get(row.managerId) ?? NOT_SHOWN),
      departments: places.get(row.id) ?? [],
      pending: pendingPeople.has(row.id),
      daysLeft: null,
    }),
  )
  for (const one of people.filter(({ status }) => status === 'active').sort(byName)) {
    for (const { id } of one.departments) department.get(id)!.people.push(one)
  }
  for (const row of invitations) {
    const left = daysLeft(row.expires_at, now)
    if (left <= 0) continue
    const place = row.department_id && department.get(row.department_id)
    people.push({
      id: row.id,
      name: row.email,
      email: row.email,
      title: null,
      role: row.role,
      status: 'invited',
      me: false,
      managesProjects: false,
      photo: null,
      timezone: null,
      managerId: null,
      managerName: null,
      departments: place ? [{ id: place.id, name: place.name }] : [],
      pending: false,
      daysLeft: left,
    })
  }
  return { people, person: new Map(people.map((one) => [one.id, one])), departments, department }
}

/** Everybody or everything below `id`, and itself. */
export function withBelow(id: string, items: Iterable<{ id: string }>, parentOf: (id: string) => string | null | undefined) {
  const all = [...items]
  const found = new Set([id])
  for (let size = 0; size !== found.size; ) {
    size = found.size
    for (const item of all) if (found.has(parentOf(item.id) ?? '')) found.add(item.id)
  }
  return found
}

/** For data/actions. */
export function useActor(): Actor {
  const db = useDb()
  const { id: orgId, userId } = useCompany()
  return useMemo(() => ({ db, userId, orgId }), [db, userId, orgId])
}
