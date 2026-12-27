import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import type { Sql } from 'postgres'
import type { VerifyToken } from './auth'
import { ApiError, toApiError } from './errors'
import type { SendMail } from './mail'
import { historyRoutes } from './routes/history'
import { invitationRoutes } from './routes/invitations'
import { orgRoutes } from './routes/orgs'
import { peopleRoutes } from './routes/people'
import { projectRoutes } from './routes/projects'
import { syncRoutes } from './routes/sync'
import type { RemoveFiles } from './storage'

export type AppDeps = {
  /** Connected as the owner of the tables. */
  sql: Sql
  verifyToken: VerifyToken
  sendMail: SendMail
  removeFiles: RemoveFiles
  now: () => Date
  /** Where the web app runs, without a trailing slash. Invitation links start with it. */
  appUrl: string
  /** Origin of the desktop app's pages, such as app://graphbrain. */
  desktopOrigin: string
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono()

  app.use(
    cors({
      origin: [new URL(deps.appUrl).origin, deps.desktopOrigin],
      allowMethods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowHeaders: ['authorization', 'content-type', 'x-client-schema'],
      maxAge: 600,
    }),
  )
  app.use(
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large', 'The request is too large.')
      },
    }),
  )

  app.route('/', orgRoutes(deps))
  app.route('/', invitationRoutes(deps))
  app.route('/', peopleRoutes(deps))
  app.route('/', projectRoutes(deps))
  app.route('/', historyRoutes(deps))
  app.route('/', syncRoutes(deps))

  app.notFound((c) => c.json({ code: 'not_found', message: 'There is nothing here.' }, 404))
  app.onError((error, c) => {
    const { status, code, message } = toApiError(error)
    // The path is left out: it can hold an invitation token.
    if (status >= 500) console.error(`${c.req.method} request failed with ${code}:`, error)
    return c.json({ code, message }, status)
  })
  return app
}
