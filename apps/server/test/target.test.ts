import { describe, expect, it } from 'vitest'
import { resolveTarget } from './helpers/target'

const mainDatabase = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

describe('resolveTarget', () => {
  it('uses the test stack by default', () => {
    const { databaseUrl, supabaseUrl } = resolveTarget({})
    expect(new URL(databaseUrl).port).toBe('55322')
    expect(new URL(supabaseUrl).port).toBe('55321')
  })

  it('refuses the main local stack unless told otherwise', () => {
    const env = { TEST_DATABASE_URL: mainDatabase }
    expect(() => resolveTarget(env)).toThrow('not the test stack')
    expect(() => resolveTarget({ TEST_SUPABASE_URL: 'http://localhost:54321' })).toThrow(
      'not the test stack',
    )
    expect(resolveTarget({ ...env, TEST_ALLOW_OTHER_STACK: '1' }).databaseUrl).toBe(mainDatabase)
  })

  it('refuses a remote database even when told otherwise', () => {
    const env = {
      TEST_DATABASE_URL: 'postgresql://postgres@db.example.com:55322/postgres',
      TEST_ALLOW_OTHER_STACK: '1',
    }
    expect(() => resolveTarget(env)).toThrow('never')
  })

  it('refuses a database URL with a query string, which can override the host', () => {
    const env = {
      TEST_DATABASE_URL:
        'postgresql://postgres:postgres@127.0.0.1:55322/postgres?host=db.example.com',
      TEST_ALLOW_OTHER_STACK: '1',
    }
    expect(() => resolveTarget(env)).toThrow('query string')
  })
})
