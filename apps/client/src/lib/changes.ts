import type { WriteOp } from '@graphbrain/domain'
import { useMemo } from 'react'
import { useRows } from './rows'
import { timezoneLabel } from './timezones'

/** `old` is in the local queue only, for a removal from a department. */
type Op = WriteOp & { old?: Record<string, unknown> }

/** One write to a row, in words. It is about a person or a department, or both. */
export type Change = {
  key: string
  membershipId?: string
  departmentId?: string
  /** It is to the person's own profile, which all their companies share. */
  own?: true
  /** Of a department that is not in the database, because creating it was refused. */
  name?: string
  /** "Title changed" */
  done: (names: Names) => string
  /** What did not happen, with what was asked for: 'Title not changed to "QA Lead"'. */
  refused: (names: Names) => string
}

/** Of people and departments by id. Undefined for those that are not on this device. */
export type Names = (id: string | undefined) => string | undefined

export const isAbout = (change: Pick<Change, 'membershipId' | 'own'>, person: { id: string; me: boolean }) =>
  change.own ? person.me : change.membershipId === person.id

/** What the server did not take. */
export type Refusal = { id: string; reason: string; changes: Change[] }

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

type Field = { name: string; refused: (value: string | undefined, names: Names) => string }
const words = (name: string, show = (value: string) => value): Field => ({
  name,
  refused: (value) => (value ? `${name} not changed to "${show(value)}"` : `${name} not removed`),
})
const HIDDEN_PERSON = 'somebody not shown to you'
const HIDDEN_DEPARTMENT = 'a department not shown to you'
const somebody = (name: string): Field => ({
  name,
  refused: (id, names) => (id ? `${name} not changed to ${names(id) ?? HIDDEN_PERSON}` : `${name} not removed`),
})

const FIELDS: Record<string, Record<string, Field>> = {
  memberships: { title: words('Title'), manager_membership_id: somebody('Line manager') },
  profiles: {
    full_name: words('Name'),
    timezone: words('Time zone', timezoneLabel),
    avatar_path: { name: 'Photo', refused: (path) => (path ? 'Photo not changed' : 'Photo not removed') },
  },
  departments: {
    name: words('Name'),
    parent_id: {
      name: 'Place',
      refused: (id, names) =>
        id ? `Not moved into ${names(id) ?? HIDDEN_DEPARTMENT}` : 'Not moved to the top level',
    },
    lead_membership_id: somebody('Lead'),
  },
  orgs: { name: words('Company name'), timezone: words('Company time zone', timezoneLabel), currency: words('Currency') },
}

type Known = {
  /** The person's own memberships, one per company. */
  mine: readonly string[]
  link: (id: string) => { department_id: string; membership_id: string } | undefined
}

export function changesOf(op: Op, key: string, known: Known): Change[] {
  const { table, id } = op
  const data = op.data ?? {}
  if (table === 'department_members') {
    const row = { ...known.link(id), ...op.old, ...data }
    const about = { key, membershipId: text(row.membership_id), departmentId: text(row.department_id) }
    const [done, not] = op.op === 'DELETE' ? ['Removed from', 'Not removed from'] : ['Added to', 'Not added to']
    return [
      {
        ...about,
        done: (names) => `${done} ${names(about.departmentId) ?? HIDDEN_DEPARTMENT}`,
        refused: (names) => `${not} ${names(about.departmentId) ?? HIDDEN_DEPARTMENT}`,
      },
    ]
  }
  const about =
    table === 'departments'
      ? { departmentId: id }
      : table === 'memberships'
        ? { membershipId: id }
        : table === 'profiles'
          ? { membershipId: known.mine[0], own: true as const }
          : {}
  if (table === 'departments' && op.op === 'PUT') {
    return [
      { key, ...about, name: text(data.name), done: () => 'Department created', refused: () => 'Department not created' },
    ]
  }
  if (table === 'departments' && data.archived_at) {
    return [{ key, ...about, done: () => 'Department archived', refused: () => 'Department not archived' }]
  }
  return Object.keys(data)
    .filter((field) => FIELDS[table]?.[field])
    .map((field) => {
      const { name, refused } = FIELDS[table]![field]!
      const value = text(data[field])
      return {
        key: `${key}-${field}`,
        ...about,
        done: () => `${name} changed`,
        refused: (names) => refused(value, names),
      }
    })
}

// Dismissing a refusal is queued too, but it is nothing to tell people about.
const QUEUED = "select id, data from ps_crud where data ->> 'type' <> 'write_rejections' order by id"
const REFUSED = `select id, message as reason, payload, created_at from write_rejections where dismissed_at is null
  union all
  select id, case reason
      when 'incomplete' then 'The data on this device was damaged, so this change may not be complete.'
      when 'too_large' then 'It was too large to upload.'
      else 'The server could not read it.' end,
    payload, created_at
  from unsent_changes where dismissed_at is null
  order by created_at desc, id`
const LINKS = 'select id, department_id, membership_id from department_members'
const MINE = `select m.id from memberships m join profiles p on p.id = m.user_id where m.status = 'active' order by m.id`

type Link = { id: string; department_id: string; membership_id: string }

/** What waits for upload, and what was refused and not dismissed yet, in all companies. */
export function useChanges(): { queued: Change[]; refusals: Refusal[] } {
  const queued = useRows<{ id: number; data: string }>(QUEUED)
  const refused = useRows<{ id: string; reason: string; payload: string }>(REFUSED)
  const links = useRows<Link>(LINKS)
  const mine = useRows<{ id: string }>(MINE)
  return useMemo(() => {
    const byId = new Map(links?.map((row) => [row.id, row]))
    const known: Known = { mine: mine?.map(({ id }) => id) ?? [], link: (id) => byId.get(id) }
    return {
      queued: (queued ?? []).flatMap(({ id, data }) => {
        const { type, ...rest } = JSON.parse(data) as Omit<Op, 'table'> & { type: string }
        return changesOf({ ...rest, table: type }, String(id), known)
      }),
      refusals: (refused ?? []).map(({ id, reason, payload }) => ({
        id,
        reason,
        changes: opsIn(payload).flatMap((op, i) => changesOf(op, `${id}-${i}`, known)),
      })),
    }
  }, [queued, refused, links, mine])
}

/** The server cuts what is nested too deep, and older versions may have sent something else. */
function opsIn(payload: string): Op[] {
  try {
    const { ops } = JSON.parse(payload) as { ops?: unknown }
    if (!Array.isArray(ops)) return []
    return ops.filter((op): op is Op => typeof op?.table === 'string' && typeof op.id === 'string')
  } catch {
    return []
  }
}
