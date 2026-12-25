import { serve } from '@hono/node-server'
import postgres from 'postgres'
import { createApp } from './app'
import { createTokenVerifier } from './auth'
import { readEnv } from './env'
import { createMailer } from './mail'

const env = readEnv(process.env)
const sql = postgres(env.databaseUrl)

const server = serve(
  {
    fetch: createApp({
      sql,
      verifyToken: createTokenVerifier(env.supabaseUrl),
      sendMail: createMailer(env.smtpUrl, env.mailFrom),
      now: () => new Date(),
      appUrl: env.appUrl,
      desktopOrigin: env.desktopOrigin,
    }).fetch,
    port: env.port,
  },
  ({ port }) => console.log(`Listening on http://localhost:${port}`),
)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void sql.end({ timeout: 5 }).then(() => process.exit(0)))
  })
}
