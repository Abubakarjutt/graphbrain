import type { SyncStreamSubscription } from '@powersync/common'
import type { Actor } from './actions'
import { createStore, type Store } from './browser'

/** In seconds. For so long its content stays on this device after it was closed. */
const TTL = 7 * 24 * 60 * 60

/** `missing`: it does not exist, or this person may not see it. The server does not tell which. */
export type ProjectState = 'loading' | 'ready' | 'missing'

export type OpenProject = {
  /** Offline, `loading` can last: an archived project comes only when it is asked for. */
  state: Pick<Store<ProjectState>, 'get' | 'subscribe'>
  close: () => void
}

/**
 * Keep it open while the project is on the screen. The content of one's own unarchived projects is always
 * on this device. That of others is asked for here, and leaves again some time after `close`.
 */
export function openProject({ db, userId }: Actor, projectId: string): OpenProject {
  const state = createStore<ProjectState>('loading')
  let closed = false
  let asked = false
  // The SDK ends a subscription that nobody holds.
  let subscription: SyncStreamSubscription | null = null

  async function look() {
    const project = await db.getOptional<{ archived: number; mine: number; here: number }>(
      `select archived_at is not null as archived,
        exists (select 1 from project_members p join memberships m on m.id = p.membership_id
          where p.project_id = projects.id and m.user_id = ? and m.status = 'active') as mine,
        exists (select 1 from project_statuses s where s.project_id = projects.id) as here
      from projects where id = ?`,
      [userId, projectId],
    )
    if (closed) return
    // Every project has statuses, and they arrive together with the rest. One without access is
    // empty, so only the list of projects tells.
    if (!project) state.set(db.currentStatus.hasSynced ? 'missing' : 'loading')
    else state.set(project.here ? 'ready' : 'loading')
    if (project && (project.archived || !project.mine)) await ask()
  }

  async function ask() {
    if (asked) return
    asked = true
    try {
      const got = await db.syncStream('project_open', { project_id: projectId }).subscribe({ ttl: TTL })
      if (closed) got.unsubscribe()
      else subscription = got
    } catch (error) {
      asked = false
      throw error
    }
  }

  const follow = () =>
    void look().catch((error: unknown) => {
      if (!closed) console.error('A project could not be looked up:', error)
    })
  const stops = [
    db.onChange({ onChange: follow }, { tables: ['projects', 'project_members', 'project_statuses', 'memberships'] }),
    db.registerListener({ statusChanged: follow }), // the first sync can end without a row
  ]
  follow()

  return {
    state,
    close() {
      closed = true
      for (const stop of stops) stop()
      subscription?.unsubscribe()
      subscription = null
    },
  }
}
