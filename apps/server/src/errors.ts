import type { ContentfulStatusCode } from 'hono/utils/http-status'

/** An answer other than success. The client shows `message` and acts on `code`. */
export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const forbidden = (message = 'You are not allowed to do this.') =>
  new ApiError(403, 'forbidden', message)
export const notFound = () => new ApiError(404, 'not_found', 'This no longer exists.')
export const unauthorized = () => new ApiError(401, 'unauthorized', 'Sign in again.')
const unavailable = () =>
  new ApiError(503, 'unavailable', 'The server is busy. Try again in a moment.')

// Rule errors raised by the database, see supabase/migrations/20261226000002.
const rules: Record<string, ApiError> = {
  last_admin: new ApiError(409, 'last_admin', 'A company needs at least one active admin.'),
  invalid: new ApiError(400, 'invalid', 'Some of the details are not valid.'),
}

// Connection failure, rollback such as a deadlock, out of resources, shutdown.
const TEMPORARY = /^(08|40|53|57)/
const NETWORK = /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|CONNECT)/

/** What to answer for anything a route throws. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  const { code, message } = error as { code?: unknown; message?: string }
  if (typeof code === 'string') {
    const rule = code === 'P0001' ? rules[message ?? ''] : undefined
    if (rule) return rule
    if (code === '22021') return rules.invalid! // text with a character Postgres cannot store
    if (code === '23503') return notFound() // also a row of another company
    if ((code.length === 5 && TEMPORARY.test(code)) || NETWORK.test(code)) return unavailable()
  }
  return new ApiError(500, 'internal', 'Something went wrong.')
}
