import type { WriteTransaction } from '@graphbrain/domain'

export const AUTH_URL = 'http://auth.test'
export const API_URL = 'http://api.test'

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | 'offline'

export function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
    clear: () => values.clear(),
  }
}

export function memoryTokenStore() {
  let value: string | null = null
  return {
    get: async () => value,
    set: async (next: string) => void (value = next),
    clear: async () => void (value = null),
  }
}

let serial = 0
export function jwt(userId: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = { sub: userId, email: `${userId}@example.com`, n: (serial += 1) }
  return `${part({ alg: 'none' })}.${part(claims)}.x`
}

export const grant = (userId: string) => ({
  access_token: jwt(userId),
  refresh_token: `refresh-${(serial += 1)}`,
  expires_in: 3600,
})

/** Supabase Auth and the write API, with answers a test can choose. */
export function fakeBackend(userId: string) {
  const uploads: { token: string; schema: string; tx: WriteTransaction }[] = []
  const calls: string[] = []
  const authBodies: Record<string, string>[] = []
  const requests: { method: string; path: string; token: string | null; body: unknown }[] = []
  const backend = {
    uploads,
    calls,
    /** What Supabase Auth was sent. */
    authBodies,
    /** What the other routes of the API were sent. */
    requests,
    otp: (() => ({ status: 200, body: {} })) as () => Answer,
    signup: (() => ({ status: 200, body: grant(userId) })) as () => Answer,
    /** The other routes of the API. */
    api: (() => ({ status: 404, body: { code: 'not_found', message: 'There is nothing here.' } })) as (
      request: (typeof requests)[number],
    ) => Answer,
    /** Answers in this order, then `applied`. */
    answers: [] as Answer[],
    /** Every upload fails as if offline. */
    uploadsDown: false,
    refresh: (() => ({ status: 200, body: grant(userId) })) as () => Answer,
    fetch: (async (input, init) => {
      const url = new URL(String(input))
      calls.push(url.pathname + url.search)
      let answer: Answer
      if (url.origin === AUTH_URL) authBodies.push(JSON.parse(String(init?.body)))
      if (url.pathname === '/auth/v1/token') answer = backend.refresh()
      else if (url.pathname === '/auth/v1/otp') answer = backend.otp()
      else if (url.pathname === '/auth/v1/signup') answer = backend.signup()
      else if (url.origin === API_URL && url.pathname !== '/sync/transactions') {
        const request = {
          method: init?.method ?? 'GET',
          path: url.pathname,
          token: new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? null,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        }
        requests.push(request)
        answer = backend.api(request)
      }
      else if (url.pathname === '/sync/transactions') {
        const headers = new Headers(init?.headers)
        uploads.push({
          token: headers.get('authorization')!.replace('Bearer ', ''),
          schema: headers.get('x-client-schema')!,
          tx: JSON.parse(String(init?.body)),
        })
        answer = backend.uploadsDown
          ? 'offline'
          : (backend.answers.shift() ?? { status: 200, body: { applied: true } })
      } else answer = { status: 204 }
      if (answer === 'offline') throw new TypeError('Failed to fetch')
      const { body, status, headers } = answer
      return new Response(
        body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
        { status, headers },
      )
    }) as typeof fetch,
  }
  return backend
}

/** What navigator.locks does within one page: one at a time per name. */
export function memoryLocks() {
  const last = new Map<string, Promise<unknown>>()
  return <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    const result = (last.get(name) ?? Promise.resolve()).then(fn, fn)
    last.set(name, result.catch(() => {}))
    return result
  }
}
