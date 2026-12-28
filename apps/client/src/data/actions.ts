import {
  can,
  currencySchema,
  depthAfterMove,
  MAX_DEPARTMENT_DEPTH,
  nameSchema,
  timezoneSchema,
  titleSchema,
  wouldCreateCycle,
  type Action,
  type Role,
} from '@graphbrain/domain'
import type { CommonPowerSyncDatabase, Transaction } from '@powersync/common'
import { SignedOutError, TooLargeError, writeChanges } from './queue'
import { saveTyped } from './unsaved'

/** Whoever makes a change, and in which company. */
export type Actor = { db: CommonPowerSyncDatabase; userId: string; orgId: string }

/** `changed` is false when everything was like that already, and nothing was written. */
export type Outcome =
  | { ok: true; id: string; changed: boolean }
  /** Nothing was written. `message` is for the person. */
  | { ok: false; message: string; field?: Field }

export type Field = 'name' | 'parent' | 'key' | 'title'
export type Written = { id: string; changed: boolean }
/** Whoever makes the change, as their company knows them. */
export type Me = { membershipId: string; role: Role; canManageProjects: boolean }

export class Refused extends Error {
  constructor(
    message: string,
    /** Where it is, for a form with more than one field. */
    readonly field?: Field,
  ) {
    super(message)
  }
}

/**
 * One change to the local database, which works offline. It checks what the server checks, so
 * that most mistakes are told at once. The server has the last word: see write_rejections.
 * Only here, nothing can be edited about somebody who has left.
 */
const change = (actor: Actor, action: Action, write: (tx: Transaction) => Promise<Written>): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    if (!can(me.role, action)) throw new Refused(NOT_ALLOWED)
    return write(tx)
  })

export const NOT_ALLOWED = 'You are not allowed to make this change.'

/** The same for what is not decided by the role alone: `write` checks it. */
export async function save(
  { db, userId, orgId }: Actor,
  write: (tx: Transaction, me: Me) => Promise<Written>,
): Promise<Outcome> {
  // The change may archive the project, or give the task away: then the text could not follow.
  await saveTyped(db)
  try {
    const done = await writeChanges(db, async (tx) => {
      const me = await tx.getOptional<{ id: string; role: Role; manages: number | null }>(
        `select id, role, can_manage_projects as manages from memberships
          where org_id = ? and user_id = ? and status = 'active'`,
        [orgId, userId],
      )
      if (!me) throw new Refused(NOT_ALLOWED)
      return write(tx, { membershipId: me.id, role: me.role, canManageProjects: me.manages === 1 })
    })
    return { ok: true, ...done }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, message: error.message, field: error.field }
    if (error instanceof TooLargeError || error instanceof SignedOutError) {
      return { ok: false, message: error.message }
    }
    console.error('A change could not be saved:', error)
    return { ok: false, message: 'This change could not be saved on this device. Try again.' }
  }
}

type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string }[] } }
}
export function check<T>(schema: Schema<T>, value: unknown, field?: Field): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new Refused(result.error.issues[0]!.message, field)
  return result.data
}

/** Writes only what is different, so that saving a form does not undo what somebody else changed. */
export async function update(tx: Transaction, table: string, id: string, values: Record<string, string | null>) {
  const before = await tx.get<Record<string, string | null>>(`select * from ${table} where id = ?`, [id])
  const names = Object.keys(values).filter((name) => values[name] !== before[name])
  if (names.length > 0) {
    await tx.execute(`update ${table} set ${names.map((name) => `${name} = ?`).join(', ')} where id = ?`, [
      ...names.map((name) => values[name]!),
      id,
    ])
  }
  return { id, changed: names.length > 0 }
}

// Departments --------------------------------------------------------------------

type Department = { id: string; parent_id: string | null; archived_at: string | null }

/** Archived ones too: they keep their place, and the server counts them. */
async function departmentsOf(tx: Transaction, orgId: string) {
  const rows = await tx.getAll<Department>(
    'select id, parent_id, archived_at from departments where org_id = ?',
    [orgId],
  )
  return new Map(rows.map((row) => [row.id, row]))
}

function openDepartment(departments: Map<string, Department>, id: string, field?: 'parent') {
  const department = departments.get(id)
  if (!department) throw new Refused('This department no longer exists.', field)
  if (department.archived_at) throw new Refused('This department is archived.', field)
  return department
}

const parentsOf = <Row extends { id: string }>(rows: Iterable<Row>, parent: (row: Row) => string | null) =>
  new Map([...rows].map((row) => [row.id, parent(row)]))

function checkPlace(departments: Map<string, Department>, id: string, parentId: string | null) {
  const parents = parentsOf(departments.values(), (row) => row.parent_id)
  if (parentId !== null) openDepartment(departments, parentId, 'parent')
  if (wouldCreateCycle(parents, id, parentId)) {
    throw new Refused('A department cannot be inside itself or inside a department below it.', 'parent')
  }
  if (depthAfterMove(parents, id, parentId) > MAX_DEPARTMENT_DEPTH) {
    throw new Refused(`Departments can be at most ${MAX_DEPARTMENT_DEPTH} levels deep.`, 'parent')
  }
}

export const createDepartment = (
  actor: Actor,
  { name, parentId }: { name: string; parentId: string | null },
): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    const id = crypto.randomUUID()
    const checked = check(nameSchema, name, 'name')
    checkPlace(await departmentsOf(tx, actor.orgId), id, parentId)
    await tx.execute('insert into departments (id, org_id, name, parent_id) values (?, ?, ?, ?)', [
      id,
      actor.orgId,
      checked,
      parentId,
    ])
    return { id, changed: true }
  })

export const renameDepartment = (actor: Actor, { id, name }: { id: string; name: string }): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    openDepartment(await departmentsOf(tx, actor.orgId), id)
    return update(tx, 'departments', id, { name: check(nameSchema, name) })
  })

/** Below another one, or to the top level with null. */
export const moveDepartment = (
  actor: Actor,
  { id, parentId }: { id: string; parentId: string | null },
): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    const departments = await departmentsOf(tx, actor.orgId)
    if (openDepartment(departments, id).parent_id === parentId) return { id, changed: false }
    checkPlace(departments, id, parentId)
    return update(tx, 'departments', id, { parent_id: parentId })
  })

export const setLead = (
  actor: Actor,
  { id, membershipId }: { id: string; membershipId: string | null },
): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    openDepartment(await departmentsOf(tx, actor.orgId), id)
    if (membershipId !== null) await activePerson(tx, actor.orgId, membershipId)
    return update(tx, 'departments', id, { lead_membership_id: membershipId })
  })

export const archiveDepartment = (actor: Actor, { id }: { id: string }): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    const departments = await departmentsOf(tx, actor.orgId)
    openDepartment(departments, id)
    if ([...departments.values()].some((one) => one.parent_id === id && !one.archived_at)) {
      throw new Refused('Move or archive the departments inside it first.')
    }
    return update(tx, 'departments', id, { archived_at: new Date().toISOString() })
  })

type Place = { departmentId: string; membershipId: string }

export const addToDepartment = (actor: Actor, { departmentId, membershipId }: Place): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    openDepartment(await departmentsOf(tx, actor.orgId), departmentId)
    await activePerson(tx, actor.orgId, membershipId)
    const [there] = await placesOf(tx, { departmentId, membershipId })
    if (there) return { id: there.id, changed: false }
    const id = crypto.randomUUID()
    await tx.execute(
      'insert into department_members (id, org_id, department_id, membership_id) values (?, ?, ?, ?)',
      [id, actor.orgId, departmentId, membershipId],
    )
    return { id, changed: true }
  })

export const removeFromDepartment = (actor: Actor, place: Place): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    const places = await placesOf(tx, place)
    for (const { id, org_id } of places) {
      if (org_id !== actor.orgId) throw new Refused('This department no longer exists.')
      await tx.execute('delete from department_members where id = ?', [id])
    }
    return { id: place.departmentId, changed: places.length > 0 }
  })

const placesOf = (tx: Transaction, { departmentId, membershipId }: Place) =>
  tx.getAll<{ id: string; org_id: string }>(
    'select id, org_id from department_members where department_id = ? and membership_id = ?',
    [departmentId, membershipId],
  )

// People ---------------------------------------------------------------------------

export async function activePerson(tx: Transaction, orgId: string, id: string) {
  const person = await tx.getOptional<{ status: string }>(
    'select status from memberships where id = ? and org_id = ?',
    [id, orgId],
  )
  if (!person) throw new Refused('This person is no longer in the company.')
  if (person.status !== 'active') throw new Refused('This person is deactivated.')
}

export const setTitle = (
  actor: Actor,
  { membershipId, title }: { membershipId: string; title: string },
): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    const checked = check(titleSchema, title)
    await activePerson(tx, actor.orgId, membershipId)
    return update(tx, 'memberships', membershipId, { title: checked })
  })

/** Whom somebody reports to, or no one with null. */
export const setManager = (
  actor: Actor,
  { membershipId, managerId }: { membershipId: string; managerId: string | null },
): Promise<Outcome> =>
  change(actor, 'org.editStructure', async (tx) => {
    await activePerson(tx, actor.orgId, membershipId)
    if (managerId !== null) {
      await activePerson(tx, actor.orgId, managerId)
      const people = await tx.getAll<{ id: string; manager: string | null }>(
        'select id, manager_membership_id as manager from memberships where org_id = ?',
        [actor.orgId],
      )
      if (wouldCreateCycle(parentsOf(people, (row) => row.manager), membershipId, managerId)) {
        throw new Refused('Nobody can report to themselves, directly or through others.')
      }
    }
    return update(tx, 'memberships', membershipId, { manager_membership_id: managerId })
  })

/** Your own, in all your companies. Memberships get their copy of it from the server. */
export const updateProfile = (
  actor: Actor,
  profile: { fullName?: string; timezone?: string; avatarPath?: string | null },
): Promise<Outcome> =>
  change(actor, 'profile.editOwn', async (tx) => {
    const { userId } = actor
    const mine = await tx.getOptional<{ timezone: string }>('select timezone from profiles where id = ?', [userId])
    if (!mine) throw new Refused('Your profile is not on this device yet. Try again when it has synced.')
    const { fullName, timezone, avatarPath } = profile
    if (avatarPath && !avatarPath.startsWith(`${userId}/`)) throw new Refused('This photo cannot be used.')
    return update(tx, 'profiles', userId, {
      ...(fullName === undefined ? {} : { full_name: check(nameSchema, fullName) }),
      // One from the server that this browser does not know can stay.
      ...(timezone === undefined || timezone === mine.timezone ? {} : { timezone: check(timezoneSchema, timezone) }),
      ...(avatarPath === undefined ? {} : { avatar_path: avatarPath }),
    })
  })

// The company ------------------------------------------------------------------------

/** Its web address cannot be changed. */
export const updateCompany = (
  actor: Actor,
  { name, timezone, currency }: { name?: string; timezone?: string; currency?: string },
): Promise<Outcome> =>
  change(actor, 'org.editSettings', async (tx) => {
    const { orgId } = actor
    const now = await tx.getOptional<{ timezone: string }>('select timezone from orgs where id = ?', [orgId])
    if (!now) throw new Refused('This company is no longer on this device.')
    return update(tx, 'orgs', orgId, {
      ...(name === undefined ? {} : { name: check(nameSchema, name) }),
      // One from the server that this browser does not know can stay.
      ...(timezone === undefined || timezone === now.timezone ? {} : { timezone: check(timezoneSchema, timezone) }),
      ...(currency === undefined ? {} : { currency: check(currencySchema, currency) }),
    })
  })

// Refused changes --------------------------------------------------------------------

/** The person has seen it. The ids are from write_rejections, unsent_changes or pending_files. */
export const dismissRefusal = (db: CommonPowerSyncDatabase, ...ids: string[]): Promise<void> =>
  setDismissed(db, ids, new Date().toISOString())

export const undoDismissal = (db: CommonPowerSyncDatabase, ...ids: string[]): Promise<void> =>
  setDismissed(db, ids, null)

const setDismissed = (db: CommonPowerSyncDatabase, ids: string[], at: string | null) =>
  writeChanges(db, async (tx) => {
    for (const id of ids) {
      await tx.execute('update write_rejections set dismissed_at = ? where id = ?', [at, id])
      await tx.execute('update unsent_changes set dismissed_at = ? where id = ?', [at, id])
      // files.ts discards it at the next start.
      await tx.execute('update pending_files set dismissed_at = ? where id = ?', [at, id])
    }
  })
