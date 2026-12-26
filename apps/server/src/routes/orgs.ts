import { randomUUID } from 'node:crypto'
import { nameSchema } from '@graphbrain/domain'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps } from '../app'
import { requireUser, type AuthEnv } from '../auth'
import { asOwnerFor } from '../db'
import { ApiError, unauthorized } from '../errors'
import { readBody } from '../request'

const newOrg = z.strictObject({
  id: z.uuid(),
  name: nameSchema,
  slug: z
    .string()
    .max(60, { error: 'Use 60 characters or fewer in the address.' })
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
      error: 'Use lowercase letters, numbers and single hyphens in the address.',
    }),
  timezone: z
    .string({ error: 'Choose a time zone.' })
    // eslint-disable-next-line no-control-regex -- Postgres refuses NUL in text
    .regex(/^[^\u0000]+$/, { error: 'Choose a time zone.' }),
  currency: z.string().regex(/^[A-Z]{3}$/, { error: 'Choose a currency.' }),
})

export function orgRoutes({ sql, verifyToken }: AppDeps) {
  const routes = new Hono<AuthEnv>()

  routes.post('/orgs', requireUser(verifyToken), async (c) => {
    const org = await readBody(c, newOrg)
    const userId = c.get('userId')
    const membershipId = randomUUID()
    try {
      // One transaction, so there is never a company without an admin.
      await asOwnerFor(sql, userId, async (tx) => {
        await tx`insert into orgs ${tx(org, 'id', 'name', 'slug', 'timezone', 'currency')}`
        await tx`insert into memberships (id, org_id, user_id, role)
          values (${membershipId}, ${org.id}, ${userId}, 'admin')`
      })
    } catch (error) {
      const { code, constraint_name: constraint } = error as Record<string, unknown>
      if (code === '23505' && constraint === 'orgs_slug_key') {
        throw new ApiError(409, 'slug_taken', 'This address is taken. Choose another.')
      }
      if (code === '23505') {
        throw new ApiError(409, 'conflict', 'The company could not be created. Try again.')
      }
      if (code === '23503') throw unauthorized() // the user no longer exists
      throw error
    }
    return c.json({ orgId: org.id, membershipId }, 201)
  })

  return routes
}
