import { browserLock, type Lock } from './browser'

/** Where the tokens are kept, as one opaque string. The desktop app supplies its own. */
export interface TokenStore {
  get(): Promise<string | null>
  set(value: string): Promise<void>
  clear(): Promise<void>
}

const TOKENS_KEY = 'graphbrain.tokens'
const ACCOUNT_KEY = 'graphbrain.account'

export const webTokenStore: TokenStore = {
  get: async () => localStorage.getItem(TOKENS_KEY),
  set: async (value) => localStorage.setItem(TOKENS_KEY, value),
  clear: async () => localStorage.removeItem(TOKENS_KEY),
}

const MAX_DAYS_WITHOUT_CONTACT = 14

export function sessionNeedsSignIn(lastContactAt: Date, now: Date): boolean {
  return now.getTime() - lastContactAt.getTime() > MAX_DAYS_WITHOUT_CONTACT * 24 * 60 * 60 * 1000
}

/** The person has to sign in again. What they changed stays queued. */
export class SignInNeededError extends Error {
  constructor() {
    super('Sign in again to sync your changes.')
  }
}

/** Somebody else is still signed in on this device. They have to sign out first. */
export class OtherAccountError extends Error {
  constructor(readonly email: string) {
    super(`${email} is still signed in on this device. Sign out first.`)
  }
}

/** Supabase Auth refused, for example a wrong password. */
export class AuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message)
  }
}

/** What Supabase Auth answers to a sign-in, and what a magic link carries. */
export type Grant = { access_token: string; refresh_token: string; expires_in: number }

type Tokens = { userId: string; access: string; refresh: string; expiresAt: number }

/** Who is signed in on this device. Holds no secret, so it can be read without the tokens. */
export type Account = {
  userId: string
  email: string
  lastContactAt: number
  signInNeeded: boolean
  /** Which database file is in use. Goes up when a damaged one is replaced. */
  generation: number
}

export type SessionDeps = {
  authUrl: string
  publishableKey: string
  tokens?: TokenStore
  storage?: Storage
  now?: () => number
  fetch?: typeof fetch
  lock?: Lock
}

/** Refresh this long before the token expires, so that it lasts for the request. */
const EXPIRY_MARGIN_MS = 60_000
const CONTACT_INTERVAL_MS = 60_000
const TIMEOUT_MS = 15_000

/**
 * The sign-in of the one account on this device, shared by all tabs.
 *
 * `account` needs no token and no network, so the app opens the local data with it
 * whatever state the tokens are in.
 */
export class Session {
  #deps: Required<SessionDeps>
  #listeners = new Set<() => void>()

  constructor(deps: SessionDeps) {
    this.#deps = {
      tokens: webTokenStore,
      storage: globalThis.localStorage,
      now: Date.now,
      fetch: (...args) => fetch(...args),
      lock: browserLock,
      ...deps,
    }
  }

  get account(): Account | null {
    const json = this.#deps.storage.getItem(ACCOUNT_KEY)
    return json ? (JSON.parse(json) as Account) : null
  }

  get signInNeeded(): boolean {
    const { account } = this
    if (!account) return true
    const { lastContactAt, signInNeeded } = account
    return signInNeeded || sessionNeedsSignIn(new Date(lastContactAt), new Date(this.#deps.now()))
  }

  /** Called when the account changes, also from another tab after `followOtherTabs`. */
  subscribe(listener: () => void) {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  followOtherTabs(target: EventTarget = window) {
    const onStorage = (event: Event) => {
      const { key } = event as StorageEvent
      if (key === ACCOUNT_KEY || key === null) this.#notify()
    }
    target.addEventListener('storage', onStorage)
    return () => target.removeEventListener('storage', onStorage)
  }

  /**
   * A token of that user that should still work. Throws SignInNeededError when only
   * signing in helps, and any other error when it is worth trying again.
   */
  async accessToken(userId: string): Promise<string> {
    const tokens = await this.#readTokens(userId)
    if (tokens.expiresAt - this.#deps.now() > EXPIRY_MARGIN_MS) return tokens.access
    return this.refresh(userId, tokens.access)
  }

  /** A new token in place of one that expired or was refused. */
  refresh(userId: string, stale: string): Promise<string> {
    return this.#deps.lock('session', async () => {
      const tokens = await this.#readTokens(userId)
      if (tokens.access !== stale) return tokens.access // another tab was faster
      let grant: Grant
      try {
        grant = await this.#request<Grant>('token?grant_type=refresh_token', {
          refresh_token: tokens.refresh,
        })
        if (!grant.access_token) throw new Error('This was not an answer from Supabase Auth.')
      } catch (error) {
        if (error instanceof AuthError && [400, 401, 403].includes(error.status)) {
          await this.requireSignIn(userId)
          throw new SignInNeededError()
        }
        throw error
      }
      await this.#saveTokens(grant)
      this.noteContact()
      return grant.access_token
    })
  }

  /** Records that the server knows this session, which starts the 14 days again. */
  noteContact() {
    const { account } = this
    const now = this.#deps.now()
    if (!account || this.signInNeeded || now - account.lastContactAt < CONTACT_INTERVAL_MS) return
    this.#saveAccount({ ...account, lastContactAt: now })
  }

  async requireSignIn(userId: string) {
    if (this.account?.userId !== userId) return
    await this.#deps.tokens.clear()
    const { account } = this // another tab may have signed out in the meantime
    if (account?.userId !== userId) return
    this.#saveAccount({ ...account, signInNeeded: true })
    this.#notify()
  }

  async signIn(email: string, password: string) {
    await this.adopt(await this.#request<Grant>('token?grant_type=password', { email, password }))
  }

  /** Signs in with what Supabase Auth handed out, by password or through a link. */
  async adopt(grant: Grant) {
    await this.#deps.lock('session', async () => {
      const claims = readClaims(grant.access_token)
      const { account } = this
      if (account && account.userId !== claims.sub) throw new OtherAccountError(account.email)
      await this.#saveTokens(grant)
      this.#saveAccount({
        userId: claims.sub,
        email: claims.email ?? '',
        lastContactAt: this.#deps.now(),
        signInNeeded: false,
        generation: account?.generation ?? 0,
      })
    })
    this.#notify()
  }

  useGeneration(userId: string, generation: number) {
    const { account } = this
    if (account?.userId === userId) this.#saveAccount({ ...account, generation })
  }

  /** Forgets the account. Works offline; then the server keeps the session until it ends by itself. */
  async clear() {
    await this.#deps.lock('session', async () => {
      const json = await this.#deps.tokens.get()
      // The account first: with it, other tabs would take missing tokens for a refused sign-in.
      this.#deps.storage.removeItem(ACCOUNT_KEY)
      await this.#deps.tokens.clear()
      if (!json) return
      const { access } = JSON.parse(json) as Tokens
      void this.#request('logout?scope=local', {}, access).catch(() => {})
    })
    this.#notify()
  }

  async #readTokens(userId: string): Promise<Tokens> {
    if (this.account?.userId !== userId || this.signInNeeded) throw new SignInNeededError()
    const json = await this.#deps.tokens.get()
    const tokens = json ? (JSON.parse(json) as Tokens) : null
    if (tokens?.userId === userId) return tokens
    // Also when another tab just changed the account, which requireSignIn checks.
    await this.requireSignIn(userId)
    throw new SignInNeededError()
  }

  async #saveTokens(grant: Grant) {
    const tokens: Tokens = {
      userId: readClaims(grant.access_token).sub,
      access: grant.access_token,
      refresh: grant.refresh_token,
      // From this device's clock, which may be wrong but is the one it is compared with.
      expiresAt: this.#deps.now() + grant.expires_in * 1000,
    }
    await this.#deps.tokens.set(JSON.stringify(tokens))
  }

  #saveAccount(account: Account) {
    this.#deps.storage.setItem(ACCOUNT_KEY, JSON.stringify(account))
  }

  #notify() {
    for (const listener of [...this.#listeners]) listener()
  }

  async #request<T>(path: string, body: unknown, token?: string): Promise<T> {
    const res = await this.#deps.fetch(`${this.#deps.authUrl}/auth/v1/${path}`, {
      method: 'POST',
      headers: {
        apikey: this.#deps.publishableKey,
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (res.ok) return (res.status === 204 ? null : await res.json()) as T
    const problem = (await res.json().catch(() => ({}))) as { error_code?: string; msg?: string }
    throw new AuthError(res.status, problem.error_code, problem.msg ?? 'Sign-in failed. Try again.')
  }
}

/** Not a check: the servers verify the token. */
function readClaims(token: string): { sub: string; email?: string } {
  const payload = token.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/')
  const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(bytes))
}
