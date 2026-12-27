import { asSeen, encodeDoc } from '@graphbrain/description'
import type { Role } from '@graphbrain/domain'
import { Hono, type Context } from 'hono'
import type { Sql, TransactionSql } from 'postgres'
import type { AppDeps } from '../app'
import { requireUser, type AuthEnv } from '../auth'
import { asOwnerFor } from '../db'
import { forbidden, notFound } from '../errors'
import { purgeHistory } from '../jobs/compactUpdates'
import { asMember, isUuid } from '../request'

type Version = { id: string; at: Date; authorMembershipIds: string[] }
type Lost = { id: string; at: Date; authorMembershipId: string | null; text: string; line: string | null }

/** Earlier versions of a description, with text that people deleted. Only while online. */
export function historyRoutes({ sql, verifyToken }: AppDeps) {
  const routes = new Hono<AuthEnv>()
  const signedIn = requireUser(verifyToken)
  // Deleted text stays off the devices, their caches too.
  const answer = (c: Context, body: object) => c.json(body, 200, { 'cache-control': 'no-store' })

  routes.get('/orgs/:orgId/tasks/:id/history', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    const history = await asReader(sql, orgId, c.get('userId'), id, async (tx) => ({
      versions: await tx<Version[]>`
        select id, at, author_membership_ids as "authorMembershipIds"
        from description_versions where task_id = ${id} order by at desc, id`,
      lostText: await tx<Lost[]>`
        select id, at, author_membership_id as "authorMembershipId", text, line
        from description_lost_text where task_id = ${id} order by at desc, id`,
    }))
    return answer(c, history)
  })

  routes.get('/orgs/:orgId/tasks/:id/history/:versionId', signedIn, async (c) => {
    const { orgId, id, versionId } = c.req.param()
    const found = await asReader(sql, orgId, c.get('userId'), id, async (tx) => {
      if (!isUuid(versionId)) throw notFound()
      // In one statement: the job that removes old text changes both.
      const [row] = await tx<(Version & { snapshot: Uint8Array; history: string })[]>`
        select v.id, v.at, v.author_membership_ids as "authorMembershipIds", v.snapshot,
          h.data as history
        from description_versions v join description_history h on h.task_id = v.task_id
        where v.task_id = ${id} and v.id = ${versionId}`
      if (!row) throw notFound()
      return row
    })
    const { snapshot, history, ...version } = found
    return answer(c, { ...version, data: encodeDoc(asSeen(history, snapshot)) })
  })

  routes.delete('/orgs/:orgId/tasks/:id/history', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    await asMember(sql, orgId, c.get('userId'), async (tx, actor) => {
      // Before looking, so that others learn nothing about which ids exist.
      if (actor.role !== 'admin') throw forbidden()
      if (!isUuid(id)) throw notFound()
      const [task] = await tx<{ projectId: string }[]>`
        select project_id as "projectId" from tasks where org_id = ${orgId} and id = ${id}`
      if (!task) throw notFound()
      // The database must not take this for an edit by the admin.
      await tx`select set_config('request.jwt.claims', '', true)`
      await purgeHistory(tx, { orgId, projectId: task.projectId, taskId: id })
    })
    return c.body(null, 204)
  })

  return routes
}

/**
 * Runs `fn` as the table owner for somebody who can read the task and is no guest. Row-level
 * security says who can. Without the company lock: it only reads.
 */
async function asReader<T>(
  sql: Sql,
  orgId: string,
  userId: string,
  taskId: string,
  fn: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  if (!isUuid(orgId)) throw forbidden()
  return asOwnerFor(sql, userId, async (tx) => {
    const [actor] = await tx<{ role: Role }[]>`select role from memberships
      where org_id = ${orgId} and user_id = ${userId} and status = 'active'`
    if (!actor || actor.role === 'guest') throw forbidden()
    if (!isUuid(taskId)) throw notFound()
    await tx`set local role authenticated`
    const [task] = await tx`select from tasks where org_id = ${orgId} and id = ${taskId}`
    await tx`reset role`
    if (!task) throw notFound()
    return fn(tx)
  })
}
