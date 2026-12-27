import { describe, expect, it } from 'vitest'
import { readEnv } from '../src/env'

const env = {
  DATABASE_URL: 'postgresql://postgres:secret@db.example.com:5432/postgres',
  SUPABASE_URL: 'https://abc.supabase.co/',
  SUPABASE_SECRET_KEY: 'sb_secret_example',
  APP_URL: 'https://app.example.com/',
  SMTP_URL: 'smtp://127.0.0.1:54325',
  MAIL_FROM: 'Graphbrain <invites@example.com>',
}

describe('readEnv', () => {
  it('fills defaults and drops trailing slashes', () => {
    expect(readEnv(env)).toEqual({
      databaseUrl: env.DATABASE_URL,
      supabaseUrl: 'https://abc.supabase.co',
      supabaseSecretKey: env.SUPABASE_SECRET_KEY,
      appUrl: 'https://app.example.com',
      desktopOrigin: 'app://graphbrain',
      smtpUrl: env.SMTP_URL,
      mailFrom: env.MAIL_FROM,
      port: 8787,
    })
  })

  it('names what is missing or wrong without printing values', () => {
    const wrong = { ...env, APP_URL: undefined, DATABASE_URL: 'mysql://root:secret@x' }
    expect(() => readEnv(wrong)).toThrow(/APP_URL/)
    expect(() => readEnv(wrong)).toThrow(/DATABASE_URL/)
    expect(() => readEnv(wrong)).not.toThrow(/secret/)
  })

  it.each([undefined, 'sb_publishable_hidden', 'eyJhidden.eyJhidden.hidden'])(
    'refuses %s as the secret key, without printing it',
    (SUPABASE_SECRET_KEY) => {
      const read = () => readEnv({ ...env, SUPABASE_SECRET_KEY })
      expect(read).toThrow(/SUPABASE_SECRET_KEY/)
      expect(read).not.toThrow(/hidden/)
    },
  )

  it.each(['*', 'https://app.example.com', 'app://graphbrain/path'])(
    'refuses the desktop origin %s',
    (DESKTOP_ORIGIN) => {
      expect(() => readEnv({ ...env, DESKTOP_ORIGIN })).toThrow(/DESKTOP_ORIGIN/)
    },
  )
})
