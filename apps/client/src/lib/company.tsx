import type { Role } from '@graphbrain/domain'
import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import { useDb, useHasSynced, useRows } from './rows'

/** A company of the signed-in person, with their own membership in it. */
export type Company = {
  /** The company's. */
  id: string
  userId: string
  name: string
  slug: string
  timezone: string
  currency: string
  membershipId: string
  role: Role
  /** 1 with the permission to manage projects. Admins need none: ask lib/projects. */
  managesProjects: number | null
  fullName: string
  email: string
  title: string | null
  personTimezone: string | null
  photo: string | null
}

// Name, time zone and photo from the profile: the copies on the membership are made by the server.
const MINE = `select o.id, m.user_id as userId, o.name, o.slug, o.timezone, o.currency, m.id as membershipId, m.role,
    m.can_manage_projects as managesProjects,
    coalesce(p.full_name, m.full_name) as fullName, m.email, m.title,
    coalesce(p.timezone, m.timezone) as personTimezone,
    case when p.id is null then m.avatar_path else p.avatar_path end as photo
  from orgs o join memberships m on m.org_id = o.id left join profiles p on p.id = m.user_id
  where m.user_id = ? and m.status = 'active'
  order by o.name collate nocase, o.id`

type Companies = { companies: readonly Company[] | undefined; complete: boolean }
const CompaniesContext = createContext<Companies>({ companies: undefined, complete: false })

/** Reads the list once for all, so that no two parts of the app disagree about it. */
export function CompaniesProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const db = useDb()
  const companies = useRows<Company>(MINE, [userId])
  const hasSynced = useHasSynced()
  // The status can tell that the first sync is done before the list above has its rows.
  const [count, setCount] = useState<number | null>(null)
  useEffect(() => {
    if (!hasSynced) return
    let gone = false
    db.getAll(MINE, [userId]).then(
      (rows) => void (gone || setCount(rows.length)),
      (error: unknown) => console.error('The companies could not be counted:', error),
    )
    return () => {
      gone = true
    }
  }, [db, userId, hasSynced, companies])
  const complete = hasSynced && companies !== undefined && count === companies.length
  return <CompaniesContext value={{ companies, complete }}>{children}</CompaniesContext>
}

/** The companies of the signed-in person. Undefined until read. */
export const useCompanies = () => use(CompaniesContext).companies

/** Whether a company that is not in the list is really not theirs, and not just on its way. */
export const useCompaniesComplete = () => use(CompaniesContext).complete

export const CompanyContext = createContext<Company | null>(null)

/** The company that is open. Only below Shell. */
export function useCompany(): Company {
  const company = use(CompanyContext)
  if (!company) throw new Error('No company is open here.')
  return company
}

export const companyPath = (company: { slug: string }, page = '') => `/c/${company.slug}${page}`

export const ROLE_NAMES: Record<Role, string> = {
  admin: 'Admin',
  hr: 'HR',
  finance: 'Finance',
  member: 'Member',
  guest: 'Guest',
}

export const ROLES = Object.keys(ROLE_NAMES) as Role[]

export const ROLE_HELP: Record<Role, string> = {
  admin: 'Can do everything, including company settings and roles.',
  hr: 'Can invite people, edit departments and line managers, and deactivate people.',
  finance: 'Same access as a member for now.',
  member: 'Can see the directory and edit their own profile.',
  guest: 'Sees only people who share a department with them.',
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
