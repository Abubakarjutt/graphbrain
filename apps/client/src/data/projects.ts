import {
  canCreateProject,
  canManageProject,
  DEFAULT_STATUSES,
  nameSchema,
  positionBetween,
  projectKeySchema,
  type ProjectRole,
  type StatusCategory,
} from '@graphbrain/domain'
import type { Transaction } from '@powersync/common'
import { placeFor, projectAccess, type Placed } from './access'
import { activePerson, check, NOT_ALLOWED, Refused, save, update, type Actor, type Me, type Outcome } from './actions'
import { linkId } from './tasks'

/** What a project, a status or a label can have: `--c-stone` and so on in the tokens. */
export const COLOURS = ['stone', 'amber', 'brick', 'rose', 'plum', 'sky', 'teal', 'sage'] as const
export type Colour = (typeof COLOURS)[number]

/** One for each of DEFAULT_STATUSES. */
const STATUS_COLOURS: readonly Colour[] = ['stone', 'sky', 'amber', 'sage']

/** Settings, people, statuses and labels. */
async function manage(
  tx: Transaction,
  me: Me,
  orgId: string,
  projectId: string,
  { archivedOk = false }: { archivedOk?: boolean } = {},
) {
  const { rights, archived } = await projectAccess(tx, me, { orgId, projectId, archivedOk: true })
  if (!canManageProject(rights)) throw new Refused(NOT_ALLOWED)
  if (archived && !archivedOk) throw new Refused('This project is archived. Restore it to change it.')
}

/**
 * With its creator as the manager and the usual statuses. If another project has the key, also one
 * that this person cannot see, the server adds a digit to it.
 */
export const createProject = (
  actor: Actor,
  { name, key, colour }: { name: string; key: string; colour: Colour },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    if (!canCreateProject({ orgRole: me.role, canManageProjects: me.canManageProjects })) throw new Refused(NOT_ALLOWED)
    const { orgId } = actor
    const id = crypto.randomUUID()
    const checked = { name: check(nameSchema, name, 'name'), key: check(projectKeySchema, key, 'key') }
    // The server goes through these in order: only the creator can add the first person, themselves.
    await tx.execute(
      'insert into projects (id, org_id, name, key, colour, created_by_membership_id) values (?, ?, ?, ?, ?, ?)',
      [id, orgId, checked.name, checked.key, colour, me.membershipId],
    )
    await tx.execute(
      'insert into project_members (id, org_id, project_id, membership_id, role) values (?, ?, ?, ?, ?)',
      [await linkId(id, me.membershipId), orgId, id, me.membershipId, 'manager'],
    )
    let position: string | null = null
    for (const [n, status] of DEFAULT_STATUSES.entries()) {
      position = positionBetween(position, null)
      await tx.execute(
        'insert into project_statuses (id, org_id, project_id, name, category, colour, position) values (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), orgId, id, status.name, status.category, STATUS_COLOURS[n] ?? 'stone', position],
      )
    }
    return { id, changed: true }
  })

export const updateProject = (
  actor: Actor,
  { id, name, key, colour }: { id: string; name?: string; key?: string; colour?: Colour },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    await manage(tx, me, actor.orgId, id)
    return update(tx, 'projects', id, {
      ...(name === undefined ? {} : { name: check(nameSchema, name, 'name') }),
      ...(key === undefined ? {} : { key: check(projectKeySchema, key, 'key') }),
      ...(colour === undefined ? {} : { colour }),
    })
  })

/** Everybody can still read it. Nobody can change it. */
export const archiveProject = (actor: Actor, { id }: { id: string }): Promise<Outcome> => setArchived(actor, id, true)

export const unarchiveProject = (actor: Actor, { id }: { id: string }): Promise<Outcome> => setArchived(actor, id, false)

const setArchived = (actor: Actor, id: string, archived: boolean) =>
  save(actor, async (tx, me) => {
    await manage(tx, me, actor.orgId, id, { archivedOk: true })
    const now = await tx.get<{ archived_at: string | null }>('select archived_at from projects where id = ?', [id])
    if (!now.archived_at === !archived) return { id, changed: false }
    return update(tx, 'projects', id, { archived_at: archived ? new Date().toISOString() : null })
  })

// People ---------------------------------------------------------------------------

type InProject = { projectId: string; membershipId: string }

const memberOf = (tx: Transaction, { projectId, membershipId }: InProject) =>
  tx.getOptional<{ id: string; role: ProjectRole }>(
    'select id, role from project_members where project_id = ? and membership_id = ?',
    [projectId, membershipId],
  )

async function mayManage(tx: Transaction, id: string) {
  const { role, manages } = await tx.get<{ role: Me['role']; manages: number | null }>(
    'select role, can_manage_projects as manages from memberships where id = ?',
    [id],
  )
  if (role === 'guest') throw new Refused('A guest cannot manage a project.')
  if (canCreateProject({ orgRole: role, canManageProjects: manages === 1 })) return
  throw new Refused('This person needs the permission to manage projects. An admin can give it to them.')
}

/** After the change. One who left, or lost the permission, does not count. */
async function keepManager(tx: Transaction, projectId: string) {
  const left = await tx.getOptional(
    `select m.id from project_members p join memberships m on m.id = p.membership_id
      where p.project_id = ? and p.role = 'manager' and m.status = 'active'
        and (m.role = 'admin' or (m.role <> 'guest' and m.can_manage_projects = 1)) limit 1`,
    [projectId],
  )
  if (!left) throw new Refused('A project needs at least one manager. Make somebody else a manager first.')
}

export const addProjectMember = (
  actor: Actor,
  { projectId, membershipId, role = 'member' }: InProject & { role?: ProjectRole },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    await manage(tx, me, actor.orgId, projectId)
    await activePerson(tx, actor.orgId, membershipId)
    const there = await memberOf(tx, { projectId, membershipId })
    if (there) return { id: there.id, changed: false }
    if (role === 'manager') await mayManage(tx, membershipId)
    // Somebody may have added them already, unknown to this device. The server finds that row by this id.
    const id = await linkId(projectId, membershipId)
    await tx.execute(
      'insert into project_members (id, org_id, project_id, membership_id, role) values (?, ?, ?, ?, ?)',
      [id, actor.orgId, projectId, membershipId, role],
    )
    return { id, changed: true }
  })

export const setMemberRole = (
  actor: Actor,
  { projectId, membershipId, role }: InProject & { role: ProjectRole },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    await manage(tx, me, actor.orgId, projectId)
    const there = await memberOf(tx, { projectId, membershipId })
    if (!there) throw new Refused('This person is no longer on the project.')
    if (there.role === role) return { id: there.id, changed: false }
    if (role === 'manager') {
      await activePerson(tx, actor.orgId, membershipId)
      await mayManage(tx, membershipId)
    }
    const done = await update(tx, 'project_members', there.id, { role })
    if (role === 'member') await keepManager(tx, projectId)
    return done
  })

/** The server takes their open tasks from them. Their text stays. */
export const removeProjectMember = (actor: Actor, { projectId, membershipId }: InProject): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    await manage(tx, me, actor.orgId, projectId)
    const there = await memberOf(tx, { projectId, membershipId })
    if (!there) return { id: projectId, changed: false }
    await tx.execute('delete from project_members where id = ?', [there.id])
    if (there.role === 'manager') await keepManager(tx, projectId)
    return { id: there.id, changed: true }
  })

// Statuses ----------------------------------------------------------------------------

/** `gone` is the one about to be deleted. */
async function keepStatuses(tx: Transaction, projectId: string, gone: string | null = null) {
  const rows = await tx.getAll<{ category: StatusCategory }>(
    'select distinct category from project_statuses where project_id = ? and id is not ?',
    [projectId, gone],
  )
  const has = (category: StatusCategory) => rows.some((row) => row.category === category)
  if (!has('not_started')) throw new Refused('A project needs a status for work that is not started.')
  if (!has('finished')) throw new Refused('A project needs a status for finished work.')
}

/**
 * A new one without `id`. `before` and `after` are the statuses it is to stand between, null at an end;
 * without them it stays where it is, or goes last.
 */
export const saveStatus = (
  actor: Actor,
  {
    projectId,
    id,
    name,
    category,
    colour,
    before,
    after,
  }: {
    projectId: string
    id?: string
    name?: string
    category?: StatusCategory
    colour?: Colour
    before?: string | null
    after?: string | null
  },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { orgId } = actor
    await manage(tx, me, orgId, projectId)
    const all = await tx.getAll<Placed>('select id, position from project_statuses where project_id = ?', [projectId])
    const place = { before: before ?? null, after: after ?? null }
    if (id === undefined) {
      const made = crypto.randomUUID()
      await tx.execute(
        'insert into project_statuses (id, org_id, project_id, name, category, colour, position) values (?, ?, ?, ?, ?, ?, ?)',
        [
          ...[made, orgId, projectId, check(nameSchema, name, 'name'), category ?? 'in_progress', colour ?? 'stone'],
          placeFor(all, { id: made, ...place })!,
        ],
      )
      return { id: made, changed: true }
    }
    if (!all.some((row) => row.id === id)) throw new Refused('This status no longer exists.')
    const moves = before !== undefined || after !== undefined
    const position = moves ? placeFor(all, { id, ...place }) : null
    const done = await update(tx, 'project_statuses', id, {
      ...(name === undefined ? {} : { name: check(nameSchema, name, 'name') }),
      ...(category === undefined ? {} : { category }),
      ...(colour === undefined ? {} : { colour }),
      ...(position === null ? {} : { position }),
    })
    if (category !== undefined) await keepStatuses(tx, projectId)
    return done
  })

/** Tasks that one change moves. A transaction can have 500 operations. */
const MOVED_AT_ONCE = 400

/**
 * Its tasks go to `moveTo` first, those in the bin too, because they can be restored. The server refuses
 * it if somebody gave another task this status meanwhile; the tasks named here then stay too.
 */
export async function deleteStatus(
  actor: Actor,
  { id, moveTo }: { id: string; moveTo: string },
): Promise<Outcome> {
  for (;;) {
    let more = false
    const outcome = await save(actor, async (tx, me) => {
      const status = await tx.getOptional<{ project_id: string }>(
        'select project_id from project_statuses where id = ? and org_id = ?',
        [id, actor.orgId],
      )
      if (!status) throw new Refused('This status no longer exists.')
      const projectId = status.project_id
      await manage(tx, me, actor.orgId, projectId)
      const target = await tx.getOptional('select id from project_statuses where id = ? and project_id = ?', [
        moveTo,
        projectId,
      ])
      if (!target || moveTo === id) throw new Refused('Choose another status for its tasks.')
      await keepStatuses(tx, projectId, id)
      const tasks = await tx.getAll<{ id: string }>(
        'select id from tasks where project_id = ? and status_id = ? order by id limit ?',
        [projectId, id, MOVED_AT_ONCE + 1],
      )
      more = tasks.length > MOVED_AT_ONCE
      for (const task of tasks.slice(0, MOVED_AT_ONCE)) {
        await tx.execute('update tasks set status_id = ? where id = ?', [moveTo, task.id])
      }
      if (!more) await tx.execute('delete from project_statuses where id = ?', [id])
      return { id, changed: true }
    })
    if (!outcome.ok || !more) return outcome
  }
}

// Labels ------------------------------------------------------------------------------

/** A new one without `id`. */
export const saveLabel = (
  actor: Actor,
  { projectId, id, name, colour }: { projectId: string; id?: string; name?: string; colour?: Colour },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    await manage(tx, me, actor.orgId, projectId)
    if (id === undefined) {
      const made = crypto.randomUUID()
      await tx.execute('insert into project_labels (id, org_id, project_id, name, colour) values (?, ?, ?, ?, ?)', [
        ...[made, actor.orgId, projectId, check(nameSchema, name, 'name'), colour ?? 'stone'],
      ])
      return { id: made, changed: true }
    }
    const label = await tx.getOptional('select id from project_labels where id = ? and project_id = ?', [id, projectId])
    if (!label) throw new Refused('This label no longer exists.')
    return update(tx, 'project_labels', id, {
      ...(name === undefined ? {} : { name: check(nameSchema, name, 'name') }),
      ...(colour === undefined ? {} : { colour }),
    })
  })

/** Tasks lose it. The server takes it off them, and sync brings that. */
export const deleteLabel = (actor: Actor, { id }: { id: string }): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const label = await tx.getOptional<{ project_id: string }>(
      'select project_id from project_labels where id = ? and org_id = ?',
      [id, actor.orgId],
    )
    if (!label) throw new Refused('This label no longer exists.')
    await manage(tx, me, actor.orgId, label.project_id)
    await tx.execute('delete from project_labels where id = ?', [id])
    return { id, changed: true }
  })
