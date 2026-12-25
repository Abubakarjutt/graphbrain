import type { WriteTransaction } from '@graphbrain/domain'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import type { AppDeps } from '../app'
import { requireUser, type AuthEnv } from '../auth'
import { ApiError } from '../errors'
import { readBody } from '../request'
import { applyTransaction } from '../write/apply'

/** Raise this when the server can no longer apply what older clients queue. */
const MIN_CLIENT_SCHEMA = 1

const requireClientSchema = createMiddleware(async (c, next) => {
  const version = c.req.header('x-client-schema') ?? ''
  if (!/^\d+$/.test(version) || Number(version) < MIN_CLIENT_SCHEMA) {
    throw new ApiError(426, 'update_required', 'Update the app to sync your changes.')
  }
  await next()
})

// Only what it takes to record a rejection. A bad operation is one, not a 400.
const transaction = z.object({ clientTxId: z.guid(), ops: z.array(z.unknown()) })

export function syncRoutes({ sql, verifyToken }: AppDeps) {
  const routes = new Hono<AuthEnv>()

  routes.post('/sync/transactions', requireUser(verifyToken), requireClientSchema, async (c) => {
    const tx = (await readBody(c, transaction)) as WriteTransaction
    return c.json(await applyTransaction(sql, c.get('userId'), tx))
  })

  return routes
}
