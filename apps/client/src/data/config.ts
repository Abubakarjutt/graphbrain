/** Public values only: everything here ends up in the browser. */
export type Config = {
  supabaseUrl: string
  publishableKey: string
  apiUrl: string
  powerSyncUrl: string
}

/** Reads the settings in .env.example. The error names the missing ones. */
export function readConfig(env: Record<string, unknown>): Config {
  const missing: string[] = []
  const read = (name: string) => {
    const value = env[name]
    if (typeof value === 'string' && value) return value.replace(/\/+$/, '')
    missing.push(name)
    return ''
  }
  const config = {
    supabaseUrl: read('VITE_SUPABASE_URL'),
    publishableKey: read('VITE_SUPABASE_PUBLISHABLE_KEY'),
    apiUrl: read('VITE_API_URL'),
    powerSyncUrl: read('VITE_POWERSYNC_URL'),
  }
  if (missing.length) throw new Error(`Missing client settings: ${missing.join(', ')}`)
  return config
}
