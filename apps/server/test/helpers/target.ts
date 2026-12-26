export type Target = { databaseUrl: string; supabaseUrl: string }

/** PowerSync in infra/test-stack/powersync. Not configurable: it only serves the test stack. */
export const TEST_POWERSYNC = {
  url: 'http://127.0.0.1:55328',
  container: 'graphbrain-test-powersync-powersync-1',
}

/** The throwaway stack in infra/test-stack, started with `npm run stack:start`. */
const TEST_STACK: Target = {
  databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
  supabaseUrl: 'http://127.0.0.1:55321',
}

/**
 * Where the tests connect. The main local Supabase holds real data, so any
 * other local stack needs TEST_ALLOW_OTHER_STACK=1. A remote one is never allowed.
 */
export function resolveTarget(env: Record<string, string | undefined>): Target {
  const target = {
    databaseUrl: env.TEST_DATABASE_URL ?? TEST_STACK.databaseUrl,
    supabaseUrl: env.TEST_SUPABASE_URL ?? TEST_STACK.supabaseUrl,
  }
  // The driver lets parameters such as ?host= override the host checked below.
  if (new URL(target.databaseUrl).search) {
    throw new Error('The test database URL cannot have a query string.')
  }
  for (const key of ['databaseUrl', 'supabaseUrl'] as const) {
    const { hostname, port } = new URL(target[key])
    if (!['127.0.0.1', 'localhost'].includes(hostname)) {
      throw new Error(`Tests write data, so they never run against ${hostname}.`)
    }
    if (port !== new URL(TEST_STACK[key]).port && env.TEST_ALLOW_OTHER_STACK !== '1') {
      throw new Error(
        `Port ${port} is not the test stack. Tests write data, and the main local stack holds real data.`,
      )
    }
  }
  return target
}
