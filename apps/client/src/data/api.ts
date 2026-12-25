import { SignInNeededError, type Session } from './session'

const TIMEOUT_MS = 20_000

/** The server refused. `message` is for the person, `code` for the app. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** No answer, or one that is not from our server, such as a Wi-Fi login page. */
export class UnreachableError extends Error {
  constructor() {
    super('Graphbrain cannot be reached. Check your connection and try again.')
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

/**
 * The actions that need a connection: companies, invitations, roles and deactivating.
 * Everything else is written to the local database, see writeChanges.
 */
export class Api {
  #deps: { apiUrl: string; session: Session; fetch?: typeof fetch }

  constructor(deps: { apiUrl: string; session: Session; fetch?: typeof fetch }) {
    this.#deps = deps
  }

  /** As the signed-in person. Null when the server answers with nothing. */
  async request<T>(method: Method, path: string, body?: unknown): Promise<T> {
    return read<T>(await asSignedIn(this.#deps.session, (token) => this.#send(method, path, body, token)))
  }

  async requestPublic<T>(path: string): Promise<T> {
    return read<T>(await this.#send('GET', path))
  }

  #send(method: Method, path: string, body?: unknown, token?: string): Promise<Response> {
    const send = this.#deps.fetch ?? ((...args) => fetch(...args))
    return reached(
      send(`${this.#deps.apiUrl}${path}`, {
        method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    )
  }
}

/** Sends with the person's token, and once more with a new one if the first is refused. */
export async function asSignedIn(
  session: Session,
  send: (token: string) => Promise<Response>,
): Promise<Response> {
  const userId = session.account?.userId
  if (!userId) throw new SignInNeededError()
  let token = await reached(session.accessToken(userId))
  let res = await send(token)
  if (res.status === 401) {
    token = await reached(session.refresh(userId, token))
    res = await send(token)
    if (res.status === 401) {
      await session.requireSignIn(userId, token)
      throw new SignInNeededError()
    }
  }
  return res
}

/** fetch rejects with these two when there is no answer. */
export const isUnreachable = (error: unknown) =>
  error instanceof UnreachableError ||
  error instanceof TypeError ||
  (error as Error | undefined)?.name === 'TimeoutError'

export async function reached<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    throw isUnreachable(error) ? new UnreachableError() : error
  }
}

async function read<T>(res: Response): Promise<T> {
  if (res.status === 204) return null as T
  const answer = (await res.json().catch(() => null)) as { code?: unknown; message?: unknown } | null
  if (res.ok && answer) return answer as T
  if (typeof answer?.code === 'string' && typeof answer.message === 'string') {
    throw new ApiError(res.status, answer.code, answer.message)
  }
  throw new UnreachableError()
}
