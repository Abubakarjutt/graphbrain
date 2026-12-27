import { loadDescription } from '@graphbrain/description'
import type { Role } from '@graphbrain/domain'
import type * as Y from 'yjs'
import type { Api } from './api'

// Earlier versions of a description. They have text that people deleted, so they are never stored on
// the device, and everything here needs a connection: it throws UnreachableError without one.

export type Version = { id: string; at: string; authorMembershipIds: string[] }
/** Text that nobody deleted and that is gone all the same. `line` is what was around it, maybe shortened. */
export type LostText = { id: string; at: string; authorMembershipId: string | null; text: string; line: string | null }
/** The newest first. */
export type History = { versions: Version[]; lostText: LostText[] }

type OfTask = { orgId: string; taskId: string }
const path = ({ orgId, taskId }: OfTask) => `/orgs/${orgId}/tasks/${taskId}/history`

/** The server refuses guests too. */
export const canSeeHistory = (role: Role) => role !== 'guest'

export const loadHistory = (api: Api, task: OfTask): Promise<History> => api.request<History>('GET', path(task))

/**
 * `doc` is only for reading: never put it into the open description. ApiError 404: the version was
 * removed since the list was loaded, so load that again.
 */
export async function loadVersion(
  api: Api,
  { versionId, ...task }: OfTask & { versionId: string },
): Promise<Version & { doc: Y.Doc }> {
  const { data, ...version } = await api.request<Version & { data: string }>('GET', `${path(task)}/${versionId}`)
  return { ...version, doc: loadDescription([data]) }
}

/** Removes all versions and deleted text for good, for admins only. The text of now stays. Ask first. */
export async function purgeHistory(api: Api, task: OfTask): Promise<void> {
  await api.request('DELETE', path(task))
}
