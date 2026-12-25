import { describe, expect, it } from 'vitest'
import { readEnv } from '../src/env'

const env = {
  DATABASE_URL: 'postgresql://postgres:secret@db.example.com:5432/postgres',
  SUPABASE_URL: 'https://abc.supabase.co/',
  APP_URL: 'https://app.example.com/',
  SMTP_URL: 'smtp://127.0.0.1:54325',
  MAIL_FROM: 'Graphbrain <invites@example.com>',
}

describe('readEnv', () => {
  it('fills defaults and drops trailing slashes', () => {
    expect(readEnv(env)).toEqual({
      databaseUrl: env.DATABASE_URL,
      supabaseUrl: 'https://abc.supabase.co',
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

  it.each(['*', 'https://app.example.com', 'app://graphbrain/path'])(
    'refuses the desktop origin %s',
    (DESKTOP_ORIGIN) => {
      expect(() => readEnv({ ...env, DESKTOP_ORIGIN })).toThrow(/DESKTOP_ORIGIN/)
    },
  )
})
