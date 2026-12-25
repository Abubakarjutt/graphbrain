import { ApiError, asSignedIn, reached } from './api'
import type { Session } from './session'

const TIMEOUT_MS = 20_000
const AT_ONCE = 6
const RETRY_MS = 30_000
const RETRIES = 5

type Deps = { supabaseUrl: string; publishableKey: string; session: Session; fetch?: typeof fetch }

/**
 * Profile photos in Supabase Storage, by the path in `avatar_path`. They need a connection,
 * so screens show initials until one is here. Kept in memory only: nothing stays on the
 * device for the next person who signs in.
 */
export class Photos {
  #deps: Deps
  /** Object URLs. Null while loading, or when there was no photo. */
  #urls = new Map<string, string | null>()
  #waiting: string[] = []
  #failures = new Map<string, number>()
  #loading = 0
  #listeners = new Set<() => void>()

  constructor(deps: Deps) {
    this.#deps = deps
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  /** Undefined until it is loaded. */
  url(path: string): string | undefined {
    return this.#urls.get(path) ?? undefined
  }

  /** Loads it, unless that was done already. After a lost connection, ask again. */
  want(path: string) {
    if (this.#urls.has(path)) return
    this.#urls.set(path, null)
    this.#waiting.push(path)
    this.#next()
  }

  #next() {
    while (this.#loading < AT_ONCE) {
      const path = this.#waiting.shift()
      if (path === undefined) return
      this.#loading += 1
      void this.#load(path).finally(() => {
        this.#loading -= 1
        this.#next()
      })
    }
  }

  async #load(path: string) {
    const urls = this.#urls
    try {
      const res = await this.#send('GET', `authenticated/avatars/${path}`)
      if (res.status === 400 || res.status === 404) return // it was replaced, or is not for this person
      if (!res.ok) {
        if (urls === this.#urls) this.#retry(path)
        return
      }
      const blob = await res.blob()
      if (urls !== this.#urls) return // signed out meanwhile
      this.#keep(path, blob)
    } catch {
      urls.delete(path)
    }
  }

  /** The server has trouble. Asks again in a while, but not for ever. */
  #retry(path: string) {
    const urls = this.#urls
    const failures = (this.#failures.get(path) ?? 0) + 1
    this.#failures.set(path, failures)
    urls.delete(path)
    if (failures > RETRIES) return
    setTimeout(() => {
      if (urls === this.#urls) this.want(path)
    }, RETRY_MS)
  }

  #keep(path: string, blob: Blob) {
    this.#urls.set(path, URL.createObjectURL(blob))
    for (const listener of [...this.#listeners]) listener()
  }

  /** Returns its path, for `avatar_path`. */
  async upload(photo: Blob): Promise<string> {
    const path = `${this.#deps.session.account?.userId}/${crypto.randomUUID()}.jpg`
    const res = await this.#send('POST', `avatars/${path}`, photo)
    if (!res.ok) throw new ApiError(res.status, 'photo_refused', 'The photo could not be saved. Try again.')
    this.#keep(path, photo)
    return path
  }

  /** Of your own. What fails stays in Storage, where only you can read it. */
  async remove(path: string) {
    await this.#send('DELETE', `avatars/${path}`).catch(() => {})
  }

  clear() {
    for (const url of this.#urls.values()) if (url) URL.revokeObjectURL(url)
    this.#urls = new Map()
    this.#waiting = []
    this.#failures.clear()
  }

  #send(method: 'GET' | 'POST' | 'DELETE', path: string, body?: Blob) {
    const { supabaseUrl, publishableKey, session, fetch: send = (...args) => fetch(...args) } = this.#deps
    return asSignedIn(session, (token) =>
      reached(
        send(`${supabaseUrl}/storage/v1/object/${path}`, {
          method,
          headers: {
            apikey: publishableKey,
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-type': body.type } : {}),
          },
          body: body ?? null,
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      ),
    )
  }
}
