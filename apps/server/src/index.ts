import { serve } from '@hono/node-server'
import postgres from 'postgres'
import { createApp } from './app'
import { createTokenVerifier } from './auth'
import { readEnv } from './env'
import { startAgeAudit } from './jobs/ageAudit'
import { startEmailUnread } from './jobs/emailUnread'
import { createMailer } from './mail'

const env = readEnv(process.env)
const sql = postgres(env.databaseUrl)
const sendMail = createMailer(env.smtpUrl, env.mailFrom)

const server = serve(
  {
    fetch: createApp({
      sql,
      verifyToken: createTokenVerifier(env.supabaseUrl),
      sendMail,
      now: () => new Date(),
      appUrl: env.appUrl,
      desktopOrigin: env.desktopOrigin,
    }).fetch,
    port: env.port,
  },
  ({ port }) => console.log(`Listening on http://localhost:${port}`),
)

const stopAgeAudit = startAgeAudit(sql)
const stopEmailUnread = startEmailUnread(sql, sendMail, env.appUrl)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopAgeAudit()
    stopEmailUnread()
    server.close(() => void sql.end({ timeout: 5 }).then(() => process.exit(0)))
  })
}
