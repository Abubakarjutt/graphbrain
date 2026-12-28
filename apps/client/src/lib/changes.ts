import type { WriteOp } from '@graphbrain/domain'
import { useMemo } from 'react'
import { FILE_KEY, FILE_WAITS, REJECTION_KEY, UNSENT_KEY } from '../data/queue'
import { refusedText } from './refusedText'
import { useRows } from './rows'
import { timezoneLabel } from './timezones'

/** `old` is in the local queue only: what a row was before it was changed or removed. */
type Op = WriteOp & { old?: Record<string, unknown> }

/** One write to a row, in words. It is about a person or a department, or both, or about `aboutId`. */
export type Change = {
  key: string
  membershipId?: string
  departmentId?: string
  /** It is to the person's own profile, which all their companies share. */
  own?: true
  /** It is to the company itself. */
  companyId?: string
  /** A project, a status, a label or a task. */
  aboutId?: string
  /** What was typed and would be lost, to copy it. */
  text?: string
  /** `text` is long, and not in the words. */
  long?: true
  /** For what is not in the database: a department whose creation was refused, a dismissal. */
  name?: string
  /** With what was typed: 'Title changed to "QA Lead"'. */
  done: (names: Names) => string
  /** What did not happen, with what was asked for: 'Title not changed to "QA Lead"'. */
  refused: (names: Names) => string
}

/** Of people, departments and what is in projects, by id. Undefined for those that are not on this device. */
export type Names = (id: string | undefined) => string | undefined

export const isAbout = (change: Pick<Change, 'membershipId' | 'own'>, person: { id: string; me: boolean }) =>
  change.own ? person.me : change.membershipId === person.id

/** What the server did not take. `onlyHere`: it could not record it either, so signing out loses it. */
export type Refusal = {
  id: string
  reason: string
  onlyHere: boolean
  changes: Change[]
  /** With what builds on it, which is shown and dismissed with it. */
  ids: string[]
}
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
const HIDDEN_PROJECT = 'a project not shown to you'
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
  projects: { name: words('Name'), key: words('Key'), colour: (_value, _names, not) => `Colour ${not}changed` },
  project_statuses: {
    name: words('Name'),
    colour: (_value, _names, not) => `Colour ${not}changed`,
    category: (_value, _names, not) => `Kind ${not}changed`,
    position: (_value, _names, not) => (not ? 'Not moved' : 'Moved'),
  },
  project_labels: { name: words('Name'), colour: (_value, _names, not) => `Colour ${not}changed` },
  tasks: {
    title: words('Title'),
    status_id: (id, names, not) => `Status ${not}changed to ${names(id) ?? 'one that is not on this device'}`,
    priority: words('Priority'),
    due_date: words('Due date'),
    assignee_membership_id: somebody('Assignee'),
    position: (_value, _names, not) => (not ? 'Not moved' : 'Moved'),
  },
  orgs: { name: words('Company name'), timezone: words('Company time zone', timezoneLabel), currency: words('Currency') },
}

type Known = {
  /** The person's own memberships, one per company. */
  mine: readonly string[]
  /** What this device knows of a row of `department_members`, `project_members`, `comments` or `task_labels`. */
  row: (table: string, id: string) => Record<string, unknown> | undefined
  /** The rows of a description that the server has. */
  server: (taskId: string) => string[]
}

const TYPED: Record<string, string> = { projects: 'name', project_statuses: 'name', project_labels: 'name', tasks: 'title' }

/** The operations of one transaction, or of several that belong together, without what goes without saying. */
export function changesOfAll(ops: Op[], key: string, known: Known): Change[] {
  // A new project comes with its creator and its statuses, and a deleted status moves its tasks.
  const alone =
    ops.find(({ op, table }) => op === 'PUT' && table === 'projects') ??
    ops.find(({ op, table }) => op === 'DELETE' && table === 'project_statuses')
  if (alone) return changesOf(alone, key, known)

  const changes: Change[] = []
  const descriptions = new Map<string, string[]>()
  const same = new Map<string, { change: Change[]; count: number }>()
  for (const [n, op] of ops.entries()) {
    if (op.table === 'task_updates') {
      const taskId = String(op.data?.task_id)
      descriptions.set(taskId, [...(descriptions.get(taskId) ?? []), String(op.data?.data)])
      continue
    }
    // The subtasks of a task, or many notifications.
    const many = op.op === 'PATCH' && ['tasks', 'notifications'].includes(op.table)
    const what = `${op.table} ${JSON.stringify(op.data)}`
    const first = many && same.get(what)
    if (first) {
      first.count += 1
      continue
    }
    const these = changesOf(op, ops.length > 1 ? `${key}-${n}` : key, known)
    if (many) same.set(what, { change: these, count: 1 })
    changes.push(...these)
  }
  for (const { change, count } of same.values()) {
    const [first] = change
    if (count === 1 || !first?.aboutId) continue
    const { done, refused } = first
    first.done = (names) => `${done(names)} (${count} tasks)`
    first.refused = (names) => `${refused(names)} (${count} tasks)`
  }
  for (const [taskId, rows] of descriptions) {
    const text = refusedText(known.server(taskId), rows)
    changes.push({
      ...{ key: `${key}-${taskId}`, aboutId: taskId, name: 'A task' },
      ...(text ? { text, long: true as const } : {}),
      done: () => 'Description changed',
      refused: () => 'Description not changed',
    })
  }
  return changes
}

const plain = (done: string, refused: string) => ({ done: () => done, refused: () => refused })

/** Of what is in projects. Null for other tables, and for changes of single fields. */
function projectChange(op: Op, key: string, known: Known): Change[] | null {
  const { table, id } = op
  const data = op.data ?? {}
  const row = { ...known.row(table, id), ...op.old, ...data }
  const typed = text(data[TYPED[table] ?? ''])
  const about = { key, aboutId: id, ...(typed ? { text: typed } : {}) }
  const inProject = (names: Names) => names(text(row.project_id)) ?? HIDDEN_PROJECT
  switch (table) {
    case 'projects':
      if (op.op === 'PUT') return [{ ...about, name: typed, ...plain('Project created', 'Project not created') }]
      if (data.archived_at === undefined) return null
      return [
        {
          ...about,
          name: 'A project',
          ...(data.archived_at
            ? plain('Project archived', 'Project not archived')
            : plain('Project restored', 'Project not restored')),
        },
      ]
    case 'project_members': {
      const what =
        op.op === 'DELETE' ? 'removed' : data.role === 'manager' ? 'made a manager' : op.op === 'PUT' ? 'added' : 'made a member'
      const who = (names: Names) => names(text(row.membership_id)) ?? 'Somebody not shown to you'
      return [
        {
          ...{ key, aboutId: text(row.project_id), name: 'A project' },
          done: (names) => `${who(names)} ${what}`,
          refused: (names) => `${who(names)} not ${what}`,
        },
      ]
    }
    case 'project_statuses':
    case 'project_labels': {
      const kind = table === 'project_labels' ? 'Label' : 'Status'
      if (op.op === 'PUT') {
        const words = plain(`${kind} "${typed}" added`, `${kind} "${typed}" not added`)
        return [{ ...about, aboutId: text(row.project_id), name: 'A project', ...words }]
      }
      const name = text(op.old?.name) ?? `A ${kind.toLowerCase()}`
      return op.op === 'DELETE' ? [{ ...about, name, ...plain(`${kind} deleted`, `${kind} not deleted`) }] : null
    }
    case 'tasks':
      if (op.op === 'PUT') {
        return [
          {
            ...{ ...about, name: typed },
            done: (names) => `Task created in ${inProject(names)}`,
            refused: (names) => `Task not created in ${inProject(names)}`,
          },
        ]
      }
      if (data.deleted_at === undefined) return null
      return [
        {
          ...{ ...about, name: 'A task' },
          ...(data.deleted_at ? plain('Moved to the bin', 'Not moved to the bin') : plain('Restored', 'Not restored')),
        },
      ]
    case 'task_labels': {
      const what = op.op === 'DELETE' ? 'removed' : 'added'
      const label = (names: Names) => `Label ${names(text(row.label_id)) ?? 'that is gone'}`
      return [
        {
          ...{ key, aboutId: text(row.task_id), name: 'A task' },
          done: (names) => `${label(names)} ${what}`,
          refused: (names) => `${label(names)} not ${what}`,
        },
      ]
    }
    case 'comments': {
      const what = op.op === 'PUT' ? 'added' : data.deleted_at || op.op === 'DELETE' ? 'deleted' : 'changed'
      const body = what === 'deleted' ? undefined : text(data.body)
      return [
        {
          ...{ key, aboutId: text(row.task_id), name: 'A task' },
          ...(body ? { text: body, long: true as const } : {}),
          ...plain(`Comment ${what}`, `Comment not ${what}`),
        },
      ]
    }
    case 'notifications':
      return [
        {
          ...{ key, name: 'Inbox' },
          ...(data.read_at ? plain('Marked as read', 'Not marked as read') : plain('Marked as unread', 'Not marked as unread')),
        },
      ]
    default:
      return null
  }
}

export function changesOf(op: Op, key: string, known: Known): Change[] {
  const { table, id } = op
  const data = op.data ?? {}
  const inProject = projectChange(op, key, known)
  if (inProject) return inProject
  if (table === 'department_members') {
    const row = { ...known.row(table, id), ...op.old, ...data }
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
            : table in TYPED
              ? { aboutId: id, name: table === 'tasks' ? 'A task' : table === 'projects' ? 'A project' : 'A project setting' }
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
    .filter((field) => FIELDS[table]?.[field] && !(field === 'position' && data.status_id))
    .map((field) => {
      const say = FIELDS[table]![field]!
      const value = text(data[field])
      return {
        key: `${key}-${field}`,
        ...about,
        ...(field === TYPED[table] && value ? { text: value } : {}),
        done: (names) => say(value, names, ''),
        refused: (names) => say(value, names, 'not '),
      }
    })
}

const QUEUED = 'select id, tx_id, data from ps_crud order by id'
/** `tx`: refusals with the same one belong together. */
const REFUSED = `select id, reason_code as code, message as reason, payload, created_at, 0 as onlyHere, ${REJECTION_KEY} as tx
  from write_rejections where dismissed_at is null
  union all
  select id, reason, case reason
      when 'incomplete' then 'The data on this device was damaged, so this change may not be complete.'
      when 'too_large' then 'It was too large to upload.'
      when 'earlier_refused' then 'It builds on text that was not accepted.'
      else 'The server could not read it.' end,
    payload, created_at, 1, ${UNSENT_KEY}
  from unsent_changes where dismissed_at is null
  union all
  select id, 'file', error, json_object('ops', json_array(json_object(
      'op', 'PUT', 'table', 'attachments', 'id', id, 'data', json_object('name', name)))), created_at, 1, ${FILE_KEY}
  from pending_files f where error is not null and dismissed_at is null
  order by created_at desc, id`
const FILES = `select f.id, f.name from pending_files f where ${FILE_WAITS} order by f.created_at, f.id`
const LINKS = `select id, department_id, null as project_id, membership_id from department_members
  union all select id, null, project_id, membership_id from project_members`
/** Only the ones that a change is about. */
const OF_TASKS = `select id, task_id, null as label_id from comments where id in (select value from json_each(?))
  union all select id, task_id, label_id from task_labels where id in (select value from json_each(?))`
/** Of tasks that were refused, what is still on this device. */
const HERE = ['tasks', 'projects', 'project_statuses']
  .map((table) => `select id from ${table} where id in (select value from json_each(?))`)
  .join(' union all ')
const DESCRIPTIONS = `select id, task_id, data from task_updates where task_id in (select value from json_each(?))
  and id not in (select id from refused_rows)
  and id not in (select data ->> 'id' from ps_crud where data ->> 'type' = 'task_updates')`

const TASK_TABLES = ['tasks', 'task_labels', 'task_updates', 'comments', 'attachments']
const REASONS: Record<string, string> = {
  project_archived: 'The project is archived. A manager can restore it.',
  parent_deleted: 'The task it belongs to is in the bin. Restore that one first.',
  earlier_refused: 'It builds on text that was not accepted.',
  not_on_project: 'This person is not on the project.',
}

/** What has to be there for a task to go to a status. */
const placesOf = ({ id, op, data }: Op) => [op === 'PUT' ? String(data?.project_id) : id, String(data?.status_id)] as const

/** Why, in words that fit what was changed. Otherwise as the server says it. `here` are ids on this device. */
export function reasonOf(code: string | null, message: string, ops: Op[], here = new Set<string>()): string {
  const has = (test: (op: Op) => boolean) => ops.some(test)
  if (code === 'invalid' && has(({ op, table }) => op === 'DELETE' && table === 'project_statuses')) {
    return 'Somebody gave a task this status in the meantime. Delete it again to move that one too.'
  }
  if (code === 'forbidden' && has(({ table }) => ['tasks', 'task_labels', 'task_updates'].includes(table))) {
    return 'You may not change this task, or not any more. It may have been given to somebody else.'
  }
  const statusGone = (op: Op) => {
    const [place, status] = placesOf(op)
    return op.table === 'tasks' && !!op.data?.status_id && here.has(place) && !here.has(status)
  }
  if (code === 'not_found' && has(statusGone)) return 'The status was deleted in the meantime. Choose another one.'
  if (code === 'not_found' && has(({ table }) => TASK_TABLES.includes(table) || table.startsWith('project'))) {
    return 'It was deleted, or you are no longer on the project.'
  }
  return REASONS[code ?? ''] ?? message
}
const MINE = `select m.id from memberships m join profiles p on p.id = m.user_id where m.status = 'active' order by m.id`

type Link = { id: string; department_id: string | null; project_id: string | null; membership_id: string }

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
  const refused = useRows<RefusedRow>(REFUSED)
  const files = useRows<{ id: string; name: string }>(FILES)
  const links = useRows<Link>(LINKS)
  const mine = useRows<{ id: string }>(MINE)

  const read = useMemo(() => {
    if (!queued || !refused) return null
    const waiting = new Map<string, { id: string; ops: Op[] }>()
    for (const { id, tx_id, data } of queued) {
      const { type, ...rest } = JSON.parse(data) as Omit<Op, 'table'> & { type: string }
      const op = { ...rest, table: type }
      // Writing a description makes a transaction every half second. For people it is one change.
      const key = type === 'task_updates' ? String(op.data?.task_id) : String(tx_id)
      const one = waiting.get(key) ?? { id: type === 'task_updates' ? String(id) : key, ops: [] }
      one.ops.push(op)
      waiting.set(key, one)
    }
    const refusals = new Map<string, { rows: RefusedRow[]; ops: Op[] }>()
    for (const row of [...refused].sort((a, b) => Number(isLater(a)) - Number(isLater(b)))) {
      const one = refusals.get(row.tx) ?? { rows: [], ops: [] }
      one.rows.push(row)
      // The row of the file is refused already, with the server's reason.
      if (row.code !== 'file' || one.ops.length === 0) one.ops.push(...opsIn(row.payload))
      refusals.set(row.tx, one)
    }
    return { waiting: [...waiting.values()], refusals: [...refusals.values()] }
  }, [queued, refused])

  const [rowIds, taskIds, placeIds] = useMemo(() => {
    const of = (ops: Op[], ...tables: string[]) => ops.filter(({ table }) => tables.includes(table))
    const lost = read?.refusals.flatMap(({ ops }) => ops) ?? []
    const all = [...(read?.waiting.flatMap(({ ops }) => ops) ?? []), ...lost]
    const unique = (ids: string[]) => JSON.stringify([...new Set(ids)].sort())
    return [
      unique(of(all, 'comments', 'task_labels').map(({ id }) => id)),
      unique(of(lost, 'task_updates').map(({ data }) => String(data?.task_id))),
      unique(of(lost, 'tasks').filter(({ data }) => data?.status_id).flatMap(placesOf)),
    ]
  }, [read])
  // These only make the words better, so the lists do not wait for them.
  const ofTasks = useRows<{ id: string; task_id: string; label_id: string | null }>(OF_TASKS, [rowIds, rowIds])
  const descriptions = useRows<{ id: string; task_id: string; data: string }>(DESCRIPTIONS, [taskIds])
  const places = useRows<{ id: string }>(HERE, [placeIds, placeIds, placeIds])

  return useMemo(() => {
    if (!read || !files || !links || !mine) return NOT_READ
    const byId = new Map<string, Record<string, unknown>>([...links, ...(ofTasks ?? [])].map((row) => [row.id, row]))
    const known: Known = {
      mine: mine.map(({ id }) => id),
      row: (_table, id) => byId.get(id),
      server: (taskId) => (descriptions ?? []).filter((row) => row.task_id === taskId).map(({ data }) => data),
    }
    const here = new Set(places?.map(({ id }) => id))
    const waiting = read.waiting.map(({ id, ops }): Waiting => ({ id, changes: changesOfAll(ops, id, known) }))
    const contents = files.map(({ id, name }): Waiting => {
      const words = { done: () => 'File to upload', refused: () => 'File not uploaded' }
      return { id, changes: [{ key: id, name, ...words }] }
    })
    return {
      waiting: [...waiting, ...contents],
      queued: waiting.flatMap(({ changes }) => changes),
      refusals: read.refusals.map(({ rows, ops }): Refusal => {
        const { id, code, reason } = rows[0]!
        return {
          ...{ id, ids: rows.map((row) => row.id), reason: reasonOf(code, reason, ops, here) },
          onlyHere: rows.some((row) => row.onlyHere === 1),
          changes: changesOfAll(ops, id, known),
        }
      }),
      ready: true,
    }
  }, [read, files, links, mine, ofTasks, descriptions, places])
}

type RefusedRow = { id: string; code: string | null; reason: string; payload: string; onlyHere: number; tx: string }
const isLater = ({ code, onlyHere }: RefusedRow) =>
  code === 'file' || (code === 'earlier_refused' && onlyHere === 1)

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
