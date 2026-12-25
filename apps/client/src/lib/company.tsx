import type { Role } from '@graphbrain/domain'
import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import { useDb, useHasSynced, useRows } from './rows'

/** A company of the signed-in person, with their own membership in it. */
export type Company = {
  /** The company's. */
  id: string
  name: string
  slug: string
  timezone: string
  currency: string
  membershipId: string
  role: Role
  fullName: string
  email: string
  title: string | null
  personTimezone: string | null
}

const MINE = `select o.id, o.name, o.slug, o.timezone, o.currency, m.id as membershipId, m.role,
    m.full_name as fullName, m.email, m.title, m.timezone as personTimezone
  from orgs o join memberships m on m.org_id = o.id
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

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
