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

/**
 * How many transactions of one user this process applies at once. Each holds a
 * database connection while it waits for its companies, and the pool is shared.
 */
const MAX_PER_USER = 2

/** Refuses with 429 instead of queueing: devices send the transaction again. */
function limitPerUser() {
  const running = new Map<string, number>()
  return async <T>(userId: string, fn: () => Promise<T>): Promise<T> => {
    const count = running.get(userId) ?? 0
    if (count >= MAX_PER_USER) {
      throw new ApiError(429, 'busy', 'Your other changes are still being saved. Try again.')
    }
    running.set(userId, count + 1)
    try {
      return await fn()
    } finally {
      const left = running.get(userId)! - 1
      if (left === 0) running.delete(userId)
      else running.set(userId, left)
    }
  }
}

export function syncRoutes({ sql, verifyToken }: AppDeps) {
  const routes = new Hono<AuthEnv>()
  const limited = limitPerUser()

  routes.post('/sync/transactions', requireUser(verifyToken), requireClientSchema, async (c) => {
    const tx = (await readBody(c, transaction)) as WriteTransaction
    const userId = c.get('userId')
    return c.json(await limited(userId, () => applyTransaction(sql, userId, tx)))
  })

  return routes
}
