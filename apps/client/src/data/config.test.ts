import { expect, it } from 'vitest'
import { readConfig } from './config'

it('reads the settings without trailing slashes, and names the missing ones', () => {
  const env = {
    VITE_SUPABASE_URL: 'http://auth/',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'key',
    VITE_API_URL: 'http://api',
    VITE_POWERSYNC_URL: 'http://sync/',
  }
  expect(readConfig(env)).toEqual({
    supabaseUrl: 'http://auth',
    publishableKey: 'key',
    apiUrl: 'http://api',
    powerSyncUrl: 'http://sync', // the SDK refuses a slash at the end
  })
  expect(() => readConfig({ ...env, VITE_API_URL: '', VITE_SUPABASE_URL: undefined })).toThrow(
    'VITE_SUPABASE_URL, VITE_API_URL',
  )
})
