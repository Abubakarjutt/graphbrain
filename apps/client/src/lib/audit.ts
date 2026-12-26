import { ROLE_NAMES } from './company'
import type { Names } from './changes'
import { timezoneLabel } from './timezones'

export type AuditRow = {
  id: string
  actor_id: string | null
  /** insert, update or delete */
  action: string
  /** The table. */
  entity: string
  entity_id: string
  /** The row as JSON, without what stays on the server. */
  before: string | null
  after: string | null
  at: string
}

export type Field = { label: string; before: string | null; after: string | null }
export type AuditEvent = {
  id: string
  at: string
  actorId: string | null
  /** Whom or what it is about. */
  subject: string
  /** 'Role changed from Member to HR' */
  what: string
  /** What changed, or for something new or deleted what it was. */
  fields: Field[]
}

type Values = Record<string, unknown>
type Show = (value: string, names: Names) => string
const asIs: Show = (value) => value
const role: Show = (value) => (ROLE_NAMES as Record<string, string>)[value] ?? value
const one: Show = (id, names) => names(id) ?? 'Somebody or something no longer listed'
const time: Show = (value) => dateTime(value)
const STATUS: Record<string, string> = { active: 'Active', deactivated: 'Deactivated' }

const FIELDS: Record<string, Record<string, [label: string, show: Show]>> = {
  orgs: {
    name: ['Company name', asIs],
    slug: ['Web address', (slug) => `/c/${slug}`],
    timezone: ['Time zone', timezoneLabel],
    currency: ['Currency', asIs],
  },
  memberships: {
    full_name: ['Name', asIs],
    email: ['Email', asIs],
    role: ['Role', role],
    status: ['Status', (value) => STATUS[value] ?? value],
    title: ['Title', asIs],
    manager_membership_id: ['Line manager', one],
    timezone: ['Time zone', timezoneLabel],
    avatar_path: ['Photo', () => 'A photo'],
  },
  departments: {
    name: ['Name', asIs],
    parent_id: ['Inside', one],
    lead_membership_id: ['Lead', one],
    archived_at: ['Archived', time],
  },
  department_members: { membership_id: ['Person', one], department_id: ['Department', one] },
  invitations: {
    email: ['Email', asIs],
    role: ['Role', role],
    department_id: ['Department', one],
    invited_by_membership_id: ['Invited by', one],
    expires_at: ['Expires', time],
    accepted_at: ['Accepted', time],
    revoked_at: ['Revoked', time],
  },
}
/** What people typed is quoted in a sentence, so that it is clear where it ends. */
const FREE_TEXT = new Set(['name', 'full_name', 'title'])
/** Says nothing to people, or is told elsewhere. */
const LEFT_OUT = new Set(['id', 'org_id', 'user_id', 'created_at', 'updated_at'])

const text = (value: unknown) =>
  value === null || value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value)

function parse(json: string | null): Values {
  try {
    const value: unknown = JSON.parse(json ?? 'null')
    return typeof value === 'object' && value !== null ? (value as Values) : {}
  } catch {
    return {}
  }
}

const formats = new Map<string, Intl.DateTimeFormat>()
/** In this device's time zone. `long` names it. */
export function dateTime(value: string, style: 'short' | 'long' = 'short'): string {
  // Older browsers want the T, and Postgres leaves out the minutes of an offset.
  const at = new Date(value.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'))
  if (Number.isNaN(at.getTime())) return value
  let format = formats.get(style)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: style === 'long' ? 'long' : 'short',
    })
    formats.set(style, format)
  }
  return format.format(at)
}

/** One entry of the audit log in words. */
export function describe(row: AuditRow, names: Names): AuditEvent {
  const { id, at, actor_id: actorId, action, entity } = row
  const [before, after] = [parse(row.before), parse(row.after)]
  const known = FIELDS[entity] ?? {}
  // Known ones in the order above, then those a newer server may have added.
  const keys = [...new Set([...Object.keys(known), ...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !LEFT_OUT.has(key) && text(before[key]) !== text(after[key]),
  )
  const fields = keys.map((key): Field => {
    const [label, show] = known[key] ?? [key.replaceAll('_', ' '), asIs]
    const say = (value: string | null) => value && show(value, names)
    return { label, before: say(text(before[key])), after: say(text(after[key])) }
  })
  const now = { ...before, ...after }
  return { id, at, actorId, subject: subjectOf(row, now, names), what: what(action, entity, before, now, keys, fields, names), fields }
}

/** By its name today, or as it was then. */
function subjectOf({ entity, entity_id }: AuditRow, now: Values, names: Names): string {
  if (entity === 'department_members') return names(text(now.membership_id) ?? undefined) ?? 'Somebody'
  if (entity === 'invitations') return text(now.email) ?? 'An invitation'
  return names(entity_id) ?? text(now.full_name) ?? text(now.name) ?? entity.replaceAll('_', ' ')
}

function what(
  action: string,
  entity: string,
  before: Values,
  now: Values,
  keys: string[],
  fields: Field[],
  names: Names,
): string {
  const department = () => one(text(now.department_id) ?? '', names)
  if (action === 'insert') {
    if (entity === 'orgs') return 'Company created'
    if (entity === 'memberships') return `Joined as ${role(text(now.role) ?? '', names)}`
    if (entity === 'departments') return 'Department created'
    if (entity === 'department_members') return `Added to ${department()}`
    if (entity === 'invitations') return `Invited as ${role(text(now.role) ?? '', names)}`
    return 'Created'
  }
  if (action === 'delete') return entity === 'department_members' ? `Removed from ${department()}` : 'Deleted'
  const changes = fields.map(({ label, before: from, after: to }, i) => {
    const key = keys[i]!
    const say = (value: string) => (FREE_TEXT.has(key) || !FIELDS[entity]?.[key] ? `"${value}"` : value)
    if (key === 'status') return to === STATUS.active ? 'Activated again' : (to ?? 'Status removed')
    if (key === 'accepted_at' && to) return 'Invitation accepted'
    if (key === 'revoked_at' && to) return 'Invitation revoked'
    if (key === 'archived_at') return to ? 'Department archived' : 'Department restored'
    if (key === 'avatar_path') return to ? 'Photo changed' : 'Photo removed'
    if (key === 'parent_id') return to ? `Moved into ${to}` : 'Moved to the top level'
    if (to === null) return `${label} removed`
    return before[key] === null || from === null ? `${label} set to ${say(to)}` : `${label} changed from ${say(from)} to ${say(to)}`
  })
  return changes.join(', ') || 'Changed'
}
