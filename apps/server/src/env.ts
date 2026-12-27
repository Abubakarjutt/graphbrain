import { z } from 'zod'

const url = (protocol: RegExp) => z.url({ protocol, error: 'missing or not a valid URL' })
const withoutSlash = (value: string) => value.replace(/\/+$/, '')

const schema = z.object({
  DATABASE_URL: url(/^postgres(ql)?$/),
  SUPABASE_URL: url(/^https?$/).transform(withoutSlash),
  SUPABASE_SECRET_KEY: z
    .string({ error: 'missing' })
    .regex(/^sb_secret_\S+$/, { error: 'must be a secret key, which starts with sb_secret_' }),
  APP_URL: url(/^https?$/).transform(withoutSlash),
  DESKTOP_ORIGIN: z
    .string()
    .regex(/^app:\/\/[a-z0-9.-]+$/, { error: 'must look like app://name' })
    .default('app://graphbrain'),
  SMTP_URL: url(/^smtps?$/),
  MAIL_FROM: z.string({ error: 'missing' }).min(1, { error: 'missing' }),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
})

export type Env = ReturnType<typeof readEnv>

/** Reads the settings in .env.example. The error names the bad ones, never their values. */
export function readEnv(source: Record<string, string | undefined>) {
  const { data, error } = schema.safeParse(source)
  if (error) {
    const problems = error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    throw new Error(`Bad server settings. ${problems.join('; ')}`)
  }
  return {
    databaseUrl: data.DATABASE_URL,
    supabaseUrl: data.SUPABASE_URL,
    supabaseSecretKey: data.SUPABASE_SECRET_KEY,
    appUrl: data.APP_URL,
    desktopOrigin: data.DESKTOP_ORIGIN,
    smtpUrl: data.SMTP_URL,
    mailFrom: data.MAIL_FROM,
    port: data.PORT,
  }
}
