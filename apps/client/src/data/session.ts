import { browserLock, type Lock } from './browser'
import type { Lost } from './queue'

/** Where the tokens are kept, as one opaque string. The desktop app supplies its own. */
export interface TokenStore {
  get(): Promise<string | null>
  set(value: string): Promise<void>
  clear(): Promise<void>
}

const TOKENS_KEY = 'graphbrain.tokens'
const ACCOUNT_KEY = 'graphbrain.account'
const DELETE_KEY = 'graphbrain.delete'
const LINK_KEY = 'graphbrain.link'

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

/**
 * Somebody is signed in, but who cannot be read. This is not the same as signed out.
 * Signing in with the same account repairs it, but only if the tokens can still be read:
 * they tell whose device this is. `adopt` throws this too when it could not.
 */
export class AccountUnreadableError extends Error {
  constructor() {
    super('The saved sign-in on this device cannot be read.')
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

/** A link from an email that this browser cannot use: it did not ask for it, or asked again since. */
export class LinkError extends Error {
  constructor() {
    super('Use the newest link, in the browser or app where you asked for it.')
  }
}

/** What Supabase Auth answers to a sign-in. */
export type Grant = { access_token: string; refresh_token: string; expires_in: number }

/** The link this browser asked for last, and where its person was going. */
type SentLink = { verifier: string; next: string; email?: string }

type Tokens = { userId: string; access: string; refresh: string; expiresAt: number }

/** Who is signed in on this device. Holds no secret, so it can be read without the tokens. */
export type Account = {
  userId: string
  email: string
  /** Another one for every sign-in, so that an unfinished sign-out ends only its own. */
  signIn?: string
  lastContactAt: number
  signInNeeded: boolean
  /**
   * Which database file is in use. Goes up when a damaged one is replaced. Null after a
   * sign-in, until the files on the device have been looked at.
   */
  generation: number | null
  /** Changes that a damaged database lost, until the person has acknowledged it. */
  queueLost?: Lost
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

  /** Null when signed out. Throws AccountUnreadableError when the record is broken. */
  get account(): Account | null {
    const json = this.#deps.storage.getItem(ACCOUNT_KEY)
    if (json === null) return null
    const account = parse<Account>(json)
    if (typeof account?.userId !== 'string' || typeof account.lastContactAt !== 'number') {
      throw new AccountUnreadableError()
    }
    return { ...account, generation: account.generation ?? null }
  }

  #accountIfReadable(): Account | null {
    try {
      return this.account
    } catch {
      return null
    }
  }

  /**
   * Another value for every sign-in, also of the same person. Null when signed out, and
   * `unreadable` when the record is broken.
   */
  get signInKey(): string | null {
    try {
      const { account } = this
      return account && (account.signIn ?? account.userId)
    } catch {
      return 'unreadable'
    }
  }

  get signInNeeded(): boolean {
    return this.expired || (this.#accountIfReadable()?.signInNeeded ?? true)
  }

  /** Too long without contact: the local data may not be shown before they sign in. */
  get expired(): boolean {
    const account = this.#accountIfReadable()
    return (
      account !== null &&
      sessionNeedsSignIn(new Date(account.lastContactAt), new Date(this.#deps.now()))
    )
  }

  get queueLost(): Lost {
    return this.#accountIfReadable()?.queueLost ?? false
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
    if (!tokens) {
      if (await this.requireSignIn(userId, null)) throw new SignInNeededError()
      return this.accessToken(userId) // somebody just signed in
    }
    if (tokens.expiresAt - this.#deps.now() > EXPIRY_MARGIN_MS) return tokens.access
    return this.refresh(userId, tokens.access)
  }

  /** A new token in place of one that expired or was refused. */
  refresh(userId: string, stale: string): Promise<string> {
    return this.#deps.lock('session', async () => {
      const tokens = await this.#readTokens(userId)
      if (!tokens) {
        await this.#dropTokens(userId)
        throw new SignInNeededError()
      }
      if (tokens.access !== stale) return tokens.access // another tab was faster
      let grant: Grant
      try {
        grant = await this.#request<Grant>('token?grant_type=refresh_token', {
          refresh_token: tokens.refresh,
        })
        if (!grant.access_token) throw new Error('This was not an answer from Supabase Auth.')
      } catch (error) {
        if (error instanceof AuthError && [400, 401, 403].includes(error.status)) {
          await this.#dropTokens(userId)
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
    const account = this.#accountIfReadable()
    const now = this.#deps.now()
    if (!account || this.signInNeeded || now - account.lastContactAt < CONTACT_INTERVAL_MS) return
    this.#saveAccount({ ...account, lastContactAt: now })
  }

  /**
   * For when the server refused the token `refused`, or there is none (null). False, with
   * nothing changed, when the tokens are others by now: a late answer must not undo a new sign-in.
   */
  requireSignIn(userId: string, refused: string | null): Promise<boolean> {
    return this.#deps.lock('session', async () => {
      const tokens = await this.#storedTokens()
      const current = tokens?.userId === userId ? tokens.access : null
      if (current !== refused) return false
      await this.#dropTokens(userId)
      return true
    })
  }

  /** Under the session lock. */
  async #dropTokens(userId: string) {
    if (this.account?.userId !== userId) return
    // Tokens that stay behind are not used: `signInNeeded` comes first.
    await this.#deps.tokens.clear().catch(logError)
    const { account } = this // another tab may have signed out in the meantime
    if (account?.userId !== userId) return
    this.#saveAccount({ ...account, signInNeeded: true })
    this.#notify()
  }

  async signIn(email: string, password: string) {
    await this.adopt(await this.#request<Grant>('token?grant_type=password', { email, password }))
  }

  /**
   * Creates an account. `confirm_email`: they have to open the link in the email first, which
   * comes back like one from `sendLink`.
   */
  async signUp(
    { email, password, fullName }: { email: string; password: string; fullName: string },
    redirectTo: string,
    next: string,
  ): Promise<'signed_in' | 'confirm_email'> {
    const answer = await this.#askForLink<Partial<Grant>>('signup', redirectTo, next, {
      email,
      password,
      data: { full_name: fullName },
    })
    if (!answer.access_token) return 'confirm_email'
    await this.adopt(answer as Grant)
    return 'signed_in'
  }

  /** Emails a link to sign in with. Does not tell when nobody has an account with that address. */
  async sendLink(email: string, redirectTo: string, next: string) {
    await this.#askForLink('otp', redirectTo, next, { email, create_user: false }).catch(
      (error: unknown) => {
        if (!(error instanceof AuthError && error.code === 'otp_disabled')) throw error
      },
    )
  }

  /**
   * With PKCE: the link carries a code that is worth nothing without the verifier kept here. So
   * nobody can be signed in to somebody else's account with a link they were sent.
   */
  async #askForLink<T>(
    path: string,
    redirectTo: string,
    next: string,
    { email, ...body }: { email: string } & Record<string, unknown>,
  ): Promise<T> {
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    const answer = await this.#request<T>(`${path}?redirect_to=${encodeURIComponent(redirectTo)}`, {
      email,
      ...body,
      code_challenge: base64Url(new Uint8Array(digest)),
      code_challenge_method: 's256',
    })
    const link: SentLink = { verifier, next, email }
    this.#deps.storage.setItem(LINK_KEY, JSON.stringify(link))
    return answer
  }

  /** Whom the link signs in that this device asked for last. Null when none is awaited. */
  get awaitedLink(): string | null {
    return parse<SentLink>(this.#deps.storage.getItem(LINK_KEY))?.email ?? null
  }

  /** Signs in with the code a link brought. Returns where the person was going. */
  async finishLink(code: string): Promise<string> {
    const link = parse<SentLink>(this.#deps.storage.getItem(LINK_KEY))
    if (!link) throw new LinkError()
    const grant = await this.#request<Grant>('token?grant_type=pkce', {
      auth_code: code,
      code_verifier: link.verifier,
    }).catch((error: unknown) => {
      const refused = error instanceof AuthError && [400, 403, 404, 422].includes(error.status)
      throw refused ? new LinkError() : error
    })
    await this.adopt(grant)
    return link.next
  }

  /** Signs in with what Supabase Auth handed out, by password or through a link. */
  async adopt(grant: Grant) {
    await this.#deps.lock('session', async () => {
      const claims = readClaims(grant.access_token)
      await this.#refuseOthers(claims.sub)
      await this.#saveTokens(grant)
      // Read only now: the data client can change these while the tokens are saved.
      const account = this.#accountIfReadable()
      this.#saveAccount({
        userId: claims.sub,
        email: claims.email ?? '',
        signIn: crypto.randomUUID(),
        lastContactAt: this.#deps.now(),
        signInNeeded: false,
        generation: account?.generation ?? null,
        ...(account?.queueLost ? { queueLost: account.queueLost } : {}),
      })
      this.#deps.storage.removeItem(LINK_KEY)
    })
    this.#notify()
  }

  /** Throws while this device belongs to somebody else, or may do so. */
  async #refuseOthers(userId: string) {
    try {
      const { account } = this
      if (account && account.userId !== userId) throw new OtherAccountError(account.email)
    } catch (error) {
      // The tokens also tell whose device this is.
      const known = error instanceof AccountUnreadableError && (await this.#storedTokens())
      if (!known || known.userId !== userId) throw error
    }
  }

  /** A loss stays recorded when a later replacement loses nothing. */
  useGeneration(userId: string, generation: number, queueLost: Lost = false) {
    const { account } = this
    if (account?.userId !== userId) return
    const lost = account.queueLost === 'all' ? 'all' : queueLost || account.queueLost
    this.#saveAccount({ ...account, generation, ...(lost ? { queueLost: lost } : {}) })
  }

  acknowledgeLoss() {
    const { account } = this
    if (!account?.queueLost) return
    this.#saveAccount({ ...account, queueLost: false })
    this.#notify()
  }

  /** Database files of accounts that signed out. Any other file may hold unsent changes. */
  get filesToDelete(): string[] {
    const files = parse<string[]>(this.#deps.storage.getItem(DELETE_KEY))
    return Array.isArray(files) ? files : []
  }

  setFilesToDelete(files: string[]) {
    const { storage } = this.#deps
    if (files.length === 0) storage.removeItem(DELETE_KEY)
    else storage.setItem(DELETE_KEY, JSON.stringify([...new Set(files)]))
  }

  /**
   * Forgets the account, and records which files are to be deleted for it. Works offline;
   * then the server keeps the session until it ends by itself. Also when the token store fails:
   * nobody is signed in any more then, and `clearLeftTokens` deletes what stayed.
   * Does nothing and returns false if `onlyIf` says no, asked when nobody can sign in meanwhile.
   */
  async clear(files: string[] = [], onlyIf = () => true): Promise<boolean> {
    const cleared = await this.#deps.lock('session', async () => {
      if (!onlyIf()) return false
      const tokens = await this.#storedTokens().catch(logError)
      if (files.length > 0) this.setFilesToDelete([...this.filesToDelete, ...files])
      // Before the tokens: with it, other tabs would take missing tokens for a refused sign-in.
      this.#deps.storage.removeItem(ACCOUNT_KEY)
      this.#deps.storage.removeItem(LINK_KEY)
      await this.#deps.tokens.clear().catch(logError)
      if (tokens) void this.#request('logout?scope=local', {}, tokens.access).catch(() => {})
      return true
    })
    if (cleared) this.#notify()
    return cleared
  }

  /** Deletes tokens that a sign-out could not delete. Throws when that fails again. */
  clearLeftTokens(): Promise<void> {
    return this.#deps.lock('session', async () => {
      if (this.#deps.storage.getItem(ACCOUNT_KEY) === null) await this.#deps.tokens.clear()
    })
  }

  async #storedTokens(): Promise<Tokens | null> {
    return parse<Tokens>(await this.#deps.tokens.get())
  }

  /** Null when that user is signed in, but without tokens. */
  async #readTokens(userId: string): Promise<Tokens | null> {
    if (this.account?.userId !== userId || this.signInNeeded) throw new SignInNeededError()
    const tokens = await this.#storedTokens()
    return tokens?.userId === userId ? tokens : null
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

const logError = (error: unknown) => console.error('The token store failed:', error)

function parse<T>(json: string | null): T | null {
  try {
    return json === null ? null : (JSON.parse(json) as T)
  } catch {
    return null
  }
}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

/** Not a check: the servers verify the token. */
function readClaims(token: string): { sub: string; email?: string } {
  const payload = token.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/')
  const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(bytes))
}
