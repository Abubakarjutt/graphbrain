import { canDeleteComment, canSeeProject } from '@graphbrain/domain'
import type { Transaction } from '@powersync/common'
import { Refused, NOT_ALLOWED, save, update, type Actor, type Me, type Outcome } from './actions'
import { liveTask } from './tasks'

/** The server's limit, which counts characters like Postgres. */
const LONGEST = 100_000

function checkText(body: string) {
  if (!body.trim()) throw new Refused('Write something first.')
  if ([...body].length > LONGEST) throw new Refused('Use 100,000 characters or fewer.')
  if (body.includes('\u0000')) throw new Refused('This text has a character that cannot be used.')
  return body
}

const listOf = (mentions: string[]) => JSON.stringify([...new Set(mentions)])

/** Memberships in `comments.mentions` or `tasks.description_mentions`: a list, or its JSON as synced. */
export function mentionedIn(value: unknown): string[] {
  let list = value
  if (typeof value === 'string') {
    try {
      list = JSON.parse(value)
    } catch {
      return []
    }
  }
  return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []
}

/** `mentions` are memberships. The server leaves out those who are not on the project. */
export const addComment = (
  actor: Actor,
  { taskId, body, mentions = [] }: { taskId: string; body: string; mentions?: string[] },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    checkText(body)
    const { task, actor: person } = await liveTask(tx, me, actor.orgId, taskId)
    if (!canSeeProject(person)) throw new Refused(NOT_ALLOWED)
    const id = crypto.randomUUID()
    await tx.execute(
      `insert into comments (id, org_id, project_id, task_id, author_membership_id, body, mentions)
        values (?, ?, ?, ?, ?, ?, ?)`,
      [id, actor.orgId, task.project_id, taskId, me.membershipId, body, listOf(mentions)],
    )
    return { id, changed: true }
  })

async function findComment(tx: Transaction, me: Me, orgId: string, id: string) {
  const row = await tx.getOptional<{ task_id: string; author: string; body: string; deleted_at: string | null }>(
    'select task_id, author_membership_id as author, body, deleted_at from comments where id = ? and org_id = ?',
    [id, orgId],
  )
  if (!row) throw new Refused('This comment no longer exists.')
  const { actor: person } = await liveTask(tx, me, orgId, row.task_id)
  return { row, person }
}

/** One's own. Without `mentions` they stay. */
export const editComment = (
  actor: Actor,
  { id, body, mentions }: { id: string; body: string; mentions?: string[] },
): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    checkText(body)
    const { row } = await findComment(tx, me, actor.orgId, id)
    if (row.deleted_at) throw new Refused('This comment was deleted.')
    if (row.author !== me.membershipId) throw new Refused(NOT_ALLOWED)
    return update(tx, 'comments', id, {
      body,
      ...(mentions === undefined ? {} : { mentions: listOf(mentions) }),
      // The server uses its own time.
      ...(body === row.body ? {} : { edited_at: new Date().toISOString() }),
    })
  })

/** Its place in the conversation stays, without the text. */
export const deleteComment = (actor: Actor, { id }: { id: string }): Promise<Outcome> =>
  save(actor, async (tx, me) => {
    const { row, person } = await findComment(tx, me, actor.orgId, id)
    if (row.deleted_at) return { id, changed: false }
    if (!canDeleteComment(person, row.author)) throw new Refused(NOT_ALLOWED)
    return update(tx, 'comments', id, { deleted_at: new Date().toISOString(), body: '', mentions: '[]' })
  })

/** The most that one change can have. */
const READ_AT_ONCE = 500

/** Notifications. Those that were read stay as they are. */
export async function markRead(actor: Actor, { ids }: { ids: string[] }): Promise<Outcome> {
  let changed = false
  for (let from = 0; ; from += READ_AT_ONCE) {
    const outcome = await save(actor, async (tx) => {
      const unread = await tx.getAll<{ id: string }>(
        `select id from notifications where read_at is null and org_id = ? and user_id = ?
          and id in (select value from json_each(?))`,
        [actor.orgId, actor.userId, JSON.stringify(ids.slice(from, from + READ_AT_ONCE))],
      )
      const now = new Date().toISOString()
      for (const { id } of unread) await tx.execute('update notifications set read_at = ? where id = ?', [now, id])
      return { id: ids[0] ?? '', changed: unread.length > 0 }
    })
    if (!outcome.ok) return outcome
    changed ||= outcome.changed
    if (from + READ_AT_ONCE >= ids.length) return { ...outcome, changed }
  }
}
