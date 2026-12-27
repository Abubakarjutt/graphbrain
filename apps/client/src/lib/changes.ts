import type { WriteOp } from '@graphbrain/domain'
import { useMemo } from 'react'
import { FILE_WAITS } from '../data/queue'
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
  /** It is to the company itself. */
  companyId?: string
  /** For what is not in the database: a department whose creation was refused, a dismissal. */
  name?: string
  /** With what was typed: 'Title changed to "QA Lead"'. */
  done: (names: Names) => string
  /** What did not happen, with what was asked for: 'Title not changed to "QA Lead"'. */
  refused: (names: Names) => string
}

/** Of people and departments by id. Undefined for those that are not on this device. */
export type Names = (id: string | undefined) => string | undefined

export const isAbout = (change: Pick<Change, 'membershipId' | 'own'>, person: { id: string; me: boolean }) =>
  change.own ? person.me : change.membershipId === person.id

/** What the server did not take. `onlyHere`: it could not record it either, so signing out loses it. */
export type Refusal = { id: string; reason: string; onlyHere: boolean; changes: Change[] }
/** One transaction in the queue. */
export type Waiting = { id: string; changes: Change[] }

const text = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** What happened to the field, or with `not` as "not " what did not. */
type Field = (value: string | undefined, names: Names, not: '' | 'not ') => string
const words =
  (name: string, show = (value: string) => value): Field =>
  (value, _names, not) =>
    value ? `${name} ${not}changed to "${show(value)}"` : `${name} ${not}removed`
const HIDDEN_PERSON = 'somebody not shown to you'
const HIDDEN_DEPARTMENT = 'a department not shown to you'
const somebody =
  (name: string): Field =>
  (id, names, not) =>
    id ? `${name} ${not}changed to ${names(id) ?? HIDDEN_PERSON}` : `${name} ${not}removed`

const FIELDS: Record<string, Record<string, Field>> = {
  memberships: { title: words('Title'), manager_membership_id: somebody('Line manager') },
  profiles: {
    full_name: words('Name'),
    timezone: words('Time zone', timezoneLabel),
    avatar_path: (path, _names, not) => `Photo ${not}${path ? 'changed' : 'removed'}`,
  },
  departments: {
    name: words('Name'),
    parent_id: (id, names, not) =>
      `${not ? 'Not moved' : 'Moved'} ${id ? `into ${names(id) ?? HIDDEN_DEPARTMENT}` : 'to the top level'}`,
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
  if (table === 'attachments') {
    const [done, refused] =
      op.op === 'DELETE' ? ['File removed', 'File not removed'] : ['File attached', 'File not attached']
    return [{ key, name: text(data.name) ?? text(op.old?.name) ?? 'A file', done: () => done, refused: () => refused }]
  }
  const about =
    table === 'departments'
      ? { departmentId: id }
      : table === 'memberships'
        ? { membershipId: id }
        : table === 'profiles'
          ? { membershipId: known.mine[0], own: true as const }
          : table === 'orgs'
            ? { companyId: id }
            : {}
  if (table === 'write_rejections') {
    return [{ key, name: 'A change that was not accepted', done: () => (data.dismissed_at ? 'Dismissed' : 'Dismissal undone'), refused: () => 'Not dismissed' }]
  }
  if (table === 'departments' && op.op === 'PUT') {
    const place = (names: Names) =>
      data.parent_id ? ` inside ${names(text(data.parent_id)) ?? HIDDEN_DEPARTMENT}` : ''
    return [
      {
        key,
        ...about,
        name: text(data.name),
        done: (names) => `Department created${place(names)}`,
        refused: (names) => `Department not created${place(names)}`,
      },
    ]
  }
  if (table === 'departments' && data.archived_at) {
    return [{ key, ...about, done: () => 'Department archived', refused: () => 'Department not archived' }]
  }
  return Object.keys(data)
    .filter((field) => FIELDS[table]?.[field])
    .map((field) => {
      const say = FIELDS[table]![field]!
      const value = text(data[field])
      return {
        key: `${key}-${field}`,
        ...about,
        done: (names) => say(value, names, ''),
        refused: (names) => say(value, names, 'not '),
      }
    })
}

const QUEUED = 'select id, tx_id, data from ps_crud order by id'
const REFUSED = `select id, message as reason, payload, created_at, 0 as onlyHere
  from write_rejections where dismissed_at is null
  union all
  select id, case reason
      when 'incomplete' then 'The data on this device was damaged, so this change may not be complete.'
      when 'too_large' then 'It was too large to upload.'
      else 'The server could not read it.' end,
    payload, created_at, 1
  from unsent_changes where dismissed_at is null
  union all
  select id, error, json_object('ops', json_array(json_object(
      'op', 'PUT', 'table', 'attachments', 'id', id, 'data', json_object('name', name)))), created_at, 1
  from pending_files where error is not null and dismissed_at is null
  order by created_at desc, id`
const FILES = `select f.id, f.name from pending_files f where ${FILE_WAITS} order by f.created_at, f.id`
const LINKS = 'select id, department_id, membership_id from department_members'
const MINE = `select m.id from memberships m join profiles p on p.id = m.user_id where m.status = 'active' order by m.id`

type Link = { id: string; department_id: string; membership_id: string }

export type Changes = {
  /** What waits for upload, by transaction: one for each time something was saved. Then files. */
  waiting: Waiting[]
  /** The same without the transactions. */
  queued: Change[]
  /** What was refused and not dismissed yet. */
  refusals: Refusal[]
  /** False, with nothing in the lists, until all of it is read. */
  ready: boolean
}
const NOT_READ: Changes = { waiting: [], queued: [], refusals: [], ready: false }

/** What did not reach the server, in all companies. */
export function useChanges(): Changes {
  const queued = useRows<{ id: number; tx_id: number; data: string }>(QUEUED)
  const refused = useRows<{ id: string; reason: string; payload: string; onlyHere: number }>(REFUSED)
  const files = useRows<{ id: string; name: string }>(FILES)
  const links = useRows<Link>(LINKS)
  const mine = useRows<{ id: string }>(MINE)
  return useMemo(() => {
    if (!queued || !refused || !files || !links || !mine) return NOT_READ
    const byId = new Map(links.map((row) => [row.id, row]))
    const known: Known = { mine: mine.map(({ id }) => id), link: (id) => byId.get(id) }
    const waiting = new Map<number, Waiting>()
    for (const { id, tx_id, data } of queued) {
      const { type, ...rest } = JSON.parse(data) as Omit<Op, 'table'> & { type: string }
      const one = waiting.get(tx_id) ?? { id: String(tx_id), changes: [] }
      one.changes.push(...changesOf({ ...rest, table: type }, String(id), known))
      waiting.set(tx_id, one)
    }
    const contents = files.map(({ id, name }): Waiting => {
      const words = { done: () => 'File to upload', refused: () => 'File not uploaded' }
      return { id, changes: [{ key: id, name, ...words }] }
    })
    return {
      waiting: [...waiting.values(), ...contents],
      queued: [...waiting.values()].flatMap(({ changes }) => changes),
      refusals: refused.map(({ id, reason, payload, onlyHere }) => ({
        id,
        reason,
        onlyHere: onlyHere === 1,
        changes: opsIn(payload).flatMap((op, i) => changesOf(op, `${id}-${i}`, known)),
      })),
      ready: true,
    }
  }, [queued, refused, files, links, mine])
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
