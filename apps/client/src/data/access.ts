import type { Actor as Rights, ProjectRole } from '@graphbrain/domain'
import { positionBetween } from '@graphbrain/domain'
import type { Transaction } from '@powersync/common'
import { Refused, type Me } from './actions'

/**
 * The project, and what this person may do in it. Refuses one that is not on this device, and an
 * archived one: nothing changes in there until it is restored.
 */
export async function projectAccess(
  tx: Transaction,
  me: Me,
  { orgId, projectId, archivedOk = false }: { orgId: string; projectId: string; archivedOk?: boolean },
): Promise<{ archived: boolean; rights: Rights }> {
  const project = await tx.getOptional<{ archived_at: string | null }>(
    'select archived_at from projects where id = ? and org_id = ?',
    [projectId, orgId],
  )
  if (!project) throw new Refused('This project no longer exists, or you are not on it.')
  if (project.archived_at && !archivedOk) throw new Refused('This project is archived. Restore it to change it.')
  const on = await tx.getOptional<{ role: ProjectRole }>(
    'select role from project_members where project_id = ? and membership_id = ?',
    [projectId, me.membershipId],
  )
  return {
    archived: project.archived_at !== null,
    rights: {
      orgRole: me.role,
      canManageProjects: me.canManageProjects,
      projectRole: on?.role ?? null,
      membershipId: me.membershipId,
    },
  }
}

export type Placed = { id: string; position: string }

/** As on a board: by position, and by id where two devices made the same one. Plain <, as in Postgres. */
export const byPosition = (a: Placed, b: Placed) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0

/**
 * A position for `id` right after `before`, otherwise right before `after`, otherwise last. A neighbour
 * that is no longer there is ignored. Null when it is in that place already.
 */
export function placeFor(
  rows: Placed[],
  { id, before, after }: { id: string; before: string | null; after: string | null },
): string | null {
  const sorted = [...rows].sort(byPosition)
  const others = sorted.filter((row) => row.id !== id)
  const indexOf = (other: string | null) => (other === null ? -1 : others.findIndex((row) => row.id === other))
  const left = indexOf(before)
  const right = indexOf(after)
  const index = left >= 0 ? left + 1 : right >= 0 ? right : others.length
  if (sorted.findIndex((row) => row.id === id) === index) return null
  const low = others[index - 1]?.position ?? null
  // Between two at the same position there is no room: it goes after both.
  const high = others.slice(index).find((row) => low === null || row.position > low)?.position ?? null
  return positionBetween(low, high)
}
