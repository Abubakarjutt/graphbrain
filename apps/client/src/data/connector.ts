import { CLIENT_SCHEMA } from '@graphbrain/domain'
import type { Authenticator, UploadMutationsOptions } from '@powersync/common'
import { browserLock, type Lock } from './browser'
import { nextUpload, setAside, setDescriptionsAside, type UnsentReason, type Upload } from './queue'
import { SignInNeededError, type Session } from './session'

const FIRST_WAIT_MS = 1_000
const LONGEST_WAIT_MS = 60_000
const TIMEOUT_MS = 30_000

export type ConnectorDeps = {
  userId: string
  apiUrl: string
  session: Session
  fetch?: typeof fetch
  lock?: Lock
  wait?: (ms: number, abort?: AbortSignal) => Promise<void>
  random?: () => number
}

/** The server cannot take what this version of the app queues. */
export class UpdateRequiredError extends Error {
  constructor() {
    super('Update the app to sync your changes.')
  }
}

/** Worth sending again later, as it is. */
class TemporaryError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs = 0,
  ) {
    super(message)
  }
}

/**
 * Gives PowerSync its token and sends the upload queue to the write API.
 *
 * PowerSync calls `upload` again a few seconds after it throws, so throwing keeps
 * the queue. These answers end a transaction: 200, whether applied or refused, and
 * 400 or 413, which the server did not record and would repeat for ever.
 */
export class Connector implements Authenticator {
  #deps: Required<ConnectorDeps>
  #listeners = new Set<() => void>()
  #token: string | null = null
  #refused = false
  #failures = 0
  #waitMs = 0
  #updateRequired = false

  constructor(deps: ConnectorDeps) {
    this.#deps = {
      fetch: (...args) => fetch(...args),
      lock: browserLock,
      wait,
      random: Math.random,
      ...deps,
    }
  }

  /** Until the page is loaded again, hopefully with a newer version. */
  get updateRequired() {
    return this.#updateRequired
  }

  /** Called when `updateRequired` changes. */
  subscribe(listener: () => void) {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }

  async resolveCredentials(): Promise<string> {
    const { session, userId } = this.#deps
    this.#token =
      this.#refused && this.#token
        ? await session.refresh(userId, this.#token)
        : await session.accessToken(userId)
    this.#refused = false
    return this.#token
  }

  /** PowerSync calls this when the token expired or was refused. */
  invalidateCredentials() {
    this.#refused = true
  }

  upload = async ({ database, abort }: UploadMutationsOptions): Promise<void> => {
    if (this.#updateRequired) throw new UpdateRequiredError()
    if (this.#waitMs > 0) await this.#deps.wait(this.#waitMs, abort)
    try {
      // PowerSync lets one tab upload at a time, but when the tabs change turns an
      // earlier request can still be on its way.
      await this.#deps.lock(`upload-${this.#deps.userId}`, async () => {
        abort?.throwIfAborted()
        const upload = await nextUpload(database)
        if (!upload) return
        const answer = upload.tooLarge ? 'too_large' : await this.#send(upload, abort)
        if (answer === 'applied') return upload.complete()
        await setDescriptionsAside(database, upload)
        await (answer === 'refused' ? upload.complete() : setAside(database, upload, answer))
      })
      this.#failures = 0
      this.#waitMs = 0
    } catch (error) {
      if (!(error instanceof SignInNeededError || error instanceof UpdateRequiredError)) {
        this.#backOff(error instanceof TemporaryError ? error.retryAfterMs : 0)
      }
      throw error
    }
  }

  /** Forgets the waiting time, for when the network is back. */
  retrySoon() {
    this.#failures = 0
    this.#waitMs = 0
  }

  async #send(upload: Upload, abort?: AbortSignal): Promise<'applied' | 'refused' | UnsentReason> {
    const { session, userId } = this.#deps
    let token = await session.accessToken(userId)
    let res = await this.#post(upload, token, abort)
    if (res.status === 401) {
      token = await session.refresh(userId, token)
      res = await this.#post(upload, token, abort)
    }
    switch (res.status) {
      case 200: {
        // A Wi-Fi login page also answers 200.
        const result = (await res.json().catch(() => null)) as { applied?: unknown } | null
        if (typeof result?.applied !== 'boolean') {
          throw new TemporaryError('This was not an answer from the server.')
        }
        session.noteContact()
        return result.applied ? 'applied' : 'refused'
      }
      case 400:
        return 'invalid'
      case 413:
        return 'too_large'
      case 401:
        if (await session.requireSignIn(userId, token)) throw new SignInNeededError()
        throw new TemporaryError('The sign-in changed while this was sent.')
      case 426:
        this.#updateRequired = true
        for (const listener of [...this.#listeners]) listener()
        throw new UpdateRequiredError()
      default: {
        const seconds = Number(res.headers.get('retry-after'))
        throw new TemporaryError(`The server answered ${res.status}.`, seconds * 1000 || 0)
      }
    }
  }

  #post({ json }: Upload, token: string, abort?: AbortSignal) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    return this.#deps.fetch(`${this.#deps.apiUrl}/sync/transactions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-client-schema': String(CLIENT_SCHEMA),
      },
      body: json,
      signal: abort ? AbortSignal.any([abort, timeout]) : timeout,
    })
  }

  /** PowerSync adds its own fixed delay to this. */
  #backOff(atLeastMs: number) {
    const wait = Math.min(FIRST_WAIT_MS * 2 ** this.#failures, LONGEST_WAIT_MS)
    this.#failures += 1
    // Spread out, so that devices do not all come back at the same moment.
    this.#waitMs = Math.max(wait * (0.75 + this.#deps.random() / 4), Math.min(atLeastMs, 5 * LONGEST_WAIT_MS))
  }
}

function wait(ms: number, abort?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      abort?.removeEventListener('abort', done)
      if (abort?.aborted) reject(abort.reason)
      else resolve()
    }
    const timer = setTimeout(done, ms)
    if (abort?.aborted) done()
    else abort?.addEventListener('abort', done)
  })
}
