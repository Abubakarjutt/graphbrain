import { serve } from '@hono/node-server'
import postgres from 'postgres'
import { createApp } from './app'
import { createTokenVerifier } from './auth'
import { readEnv } from './env'
import { ageAudit } from './jobs/ageAudit'
import { ageHistory } from './jobs/ageHistory'
import { ageProjects } from './jobs/ageProjects'
import { compactUpdates } from './jobs/compactUpdates'
import { startDaily, startEvery } from './jobs/daily'
import { startEmailUnread } from './jobs/emailUnread'
import { emptyBin } from './jobs/emptyBin'
import { createMailer } from './mail'
import { createFileRemover } from './storage'

const env = readEnv(process.env)
const sql = postgres(env.databaseUrl)
const sendMail = createMailer(env.smtpUrl, env.mailFrom)
const removeFiles = createFileRemover(env.supabaseUrl, env.supabaseSecretKey)

const server = serve(
  {
    fetch: createApp({
      sql,
      verifyToken: createTokenVerifier(env.supabaseUrl),
      sendMail,
      removeFiles,
      now: () => new Date(),
      appUrl: env.appUrl,
      desktopOrigin: env.desktopOrigin,
    }).fetch,
    port: env.port,
  },
  ({ port }) => console.log(`Listening on http://localhost:${port}`),
)

const stopJobs = [
  startDaily('Ageing the audit log', () => ageAudit(sql, new Date())),
  startEmailUnread(sql, sendMail, env.appUrl),
  startDaily('Ageing task history and notifications', () => ageProjects(sql, new Date())),
  startDaily('Removing old deleted text', () => ageHistory(sql, new Date())),
  startEvery(60_000, 'Compacting descriptions', () => compactUpdates(sql, new Date())),
  startDaily('Emptying the bin', () => emptyBin(sql, removeFiles, new Date())),
]

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    for (const stop of stopJobs) stop()
    server.close(() => void sql.end({ timeout: 5 }).then(() => process.exit(0)))
  })
}
