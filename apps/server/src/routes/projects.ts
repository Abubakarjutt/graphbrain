import { canDeleteProject } from '@graphbrain/domain'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps } from '../app'
import { requireUser, type AuthEnv } from '../auth'
import { ApiError, forbidden, notFound } from '../errors'
import { deleteFiles, recordFiles } from '../jobs/deleteFiles'
import { asMember, isUuid, readBody } from '../request'
import { findTarget } from './people'

const permission = z.strictObject({ allowed: z.boolean({ error: 'Choose on or off.' }) })
const confirmation = z.strictObject({
  confirmName: z.string({ error: 'Type the name of the project.' }),
})

/** What people do with projects only while online. The rest goes through /sync/transactions. */
export function projectRoutes({ sql, verifyToken, removeFiles }: AppDeps) {
  const routes = new Hono<AuthEnv>()
  const signedIn = requireUser(verifyToken)

  routes.patch('/orgs/:orgId/members/:id/manage-projects', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    const { allowed } = await readBody(c, permission)
    await asMember(sql, orgId, c.get('userId'), async (tx, actor) => {
      // The permission comes on top of the role, so it takes the same right.
      const target = await findTarget(tx, actor.role, 'people.changeRole', orgId, id)
      if (allowed && target.role === 'guest') {
        throw new ApiError(409, 'guest', 'A guest cannot manage projects.')
      }
      await tx`update memberships set can_manage_projects = ${allowed}
        where org_id = ${orgId} and id = ${id}`
    })
    return c.body(null, 204)
  })

  routes.delete('/orgs/:orgId/projects/:id', signedIn, async (c) => {
    const { orgId, id } = c.req.param()
    const { confirmName } = await readBody(c, confirmation)
    const paths = await asMember(sql, orgId, c.get('userId'), async (tx, actor) => {
      // Before looking, so that others learn nothing about which ids exist.
      if (!canDeleteProject({ orgRole: actor.role })) throw forbidden()
      if (!isUuid(id)) throw notFound()
      const [project] = await tx<{ name: string }[]>`
        select name from projects where org_id = ${orgId} and id = ${id}`
      if (!project) throw notFound()
      if (confirmName.trim() !== project.name.trim()) {
        throw new ApiError(400, 'name_mismatch', 'This is not the name of the project.')
      }
      // New tasks wait for the company lock.
      const tasks = await tx<{ id: string }[]>`
        select id from tasks where org_id = ${orgId} and project_id = ${id}`
      const files = await recordFiles(tx, tasks.map((task) => task.id))
      await tx`delete from projects where org_id = ${orgId} and id = ${id}`
      return files
    })
    // The project is gone, so the answer does not wait for storage.
    void deleteFiles(sql, removeFiles, paths)
    return c.body(null, 204)
  })

  return routes
}
