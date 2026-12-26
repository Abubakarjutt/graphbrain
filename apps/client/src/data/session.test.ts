import { describe, expect, it, vi } from 'vitest'
import {
  AUTH_URL,
  fakeBackend,
  grant,
  memoryLocks,
  memoryStorage,
  memoryTokenStore,
} from '../../test/backend'
import { LinkError, OtherAccountError, Session, sessionNeedsSignIn, SignInNeededError } from './session'

const DAY = 24 * 60 * 60 * 1000

function setup() {
  const backend = fakeBackend('ann')
  const clock = { now: Date.parse('2026-12-26T10:00:00Z') }
  const deps = {
    authUrl: AUTH_URL,
    publishableKey: 'key',
    tokens: memoryTokenStore(),
    storage: memoryStorage(),
    now: () => clock.now,
    fetch: backend.fetch,
    lock: memoryLocks(),
  }
  return { backend, clock, deps, session: new Session(deps) }
}

describe('sessionNeedsSignIn', () => {
  const now = new Date('2026-12-26T10:00:00Z')
  it('is false at 14 days and true after', () => {
    expect(sessionNeedsSignIn(new Date(now.getTime() - 14 * DAY), now)).toBe(false)
    expect(sessionNeedsSignIn(new Date(now.getTime() - 14 * DAY - 1), now)).toBe(true)
  })
})

describe('Session', () => {
  it('knows the account after a restart without any request', async () => {
    const { deps, session, backend } = setup()
    await session.adopt(grant('ann'))
    const restarted = new Session(deps)
    expect(restarted.account).toMatchObject({ userId: 'ann', email: 'ann@example.com' })
    expect(restarted.signInNeeded).toBe(false)
    expect(backend.calls).toEqual([])
  })

  it('stays signed in when an expired token cannot be refreshed offline', async () => {
    const { session, clock, backend } = setup()
    await session.adopt(grant('ann'))
    clock.now += 2 * 60 * 60 * 1000
    backend.refresh = () => 'offline'
    await expect(session.accessToken('ann')).rejects.not.toBeInstanceOf(SignInNeededError)
    expect(session.signInNeeded).toBe(false)
    backend.refresh = () => ({ status: 200, body: grant('ann') })
    await expect(session.accessToken('ann')).resolves.toBeTypeOf('string')
  })

  it.each([429, 500, 503])('stays signed in when a refresh answers %i', async (status) => {
    const { session, clock, backend } = setup()
    await session.adopt(grant('ann'))
    clock.now += 2 * 60 * 60 * 1000
    backend.refresh = () => ({ status, body: {} })
    await expect(session.accessToken('ann')).rejects.not.toBeInstanceOf(SignInNeededError)
    expect(session.signInNeeded).toBe(false)
  })

  it('asks for sign-in when the refresh is refused, and remembers it', async () => {
    const { session, clock, backend, deps } = setup()
    const changed = vi.fn()
    session.subscribe(changed)
    await session.adopt(grant('ann'))
    changed.mockClear()
    clock.now += 2 * 60 * 60 * 1000
    backend.refresh = () => ({ status: 400, body: { error_code: 'refresh_token_not_found' } })
    await expect(session.accessToken('ann')).rejects.toBeInstanceOf(SignInNeededError)
    expect(changed).toHaveBeenCalled()
    expect(new Session(deps).signInNeeded).toBe(true)
    expect(new Session(deps).account?.userId).toBe('ann')
  })

  it('refreshes once for two tabs that ask at the same time', async () => {
    const { session, clock, backend, deps } = setup()
    await session.adopt(grant('ann'))
    clock.now += 2 * 60 * 60 * 1000
    const [a, b] = await Promise.all([
      session.accessToken('ann'),
      new Session(deps).accessToken('ann'),
    ])
    expect(a).toBe(b)
    expect(backend.calls).toHaveLength(1)
  })

  it('needs sign-in after more than 14 days without contact, without trying a refresh', async () => {
    const { session, clock, backend } = setup()
    await session.adopt(grant('ann'))
    clock.now += 14 * DAY + 1
    expect(session.signInNeeded).toBe(true)
    session.noteContact() // too late
    await expect(session.accessToken('ann')).rejects.toBeInstanceOf(SignInNeededError)
    expect(backend.calls).toEqual([])
    await session.adopt(grant('ann'))
    expect(session.signInNeeded).toBe(false)
  })

  it('counts the 14 days from the last contact', async () => {
    const { session, clock } = setup()
    await session.adopt(grant('ann'))
    clock.now += 10 * DAY
    session.noteContact()
    clock.now += 10 * DAY
    expect(session.signInNeeded).toBe(false)
  })

  it('never hands one account the token of another', async () => {
    const { session } = setup()
    await session.adopt(grant('ann'))
    await expect(session.accessToken('bob')).rejects.toBeInstanceOf(SignInNeededError)
    expect(session.signInNeeded).toBe(false)
  })

  it('refuses another account until the first one signs out', async () => {
    const { session } = setup()
    await session.adopt(grant('ann'))
    await expect(session.adopt(grant('bob'))).rejects.toBeInstanceOf(OtherAccountError)
    await expect(session.accessToken('ann')).resolves.toBeTypeOf('string')
    await session.clear()
    await session.adopt(grant('bob'))
    expect(session.account?.userId).toBe('bob')
  })

  it('keeps a sign-in that is newer than the refused token', async () => {
    const { session } = await setup()
    await session.adopt(grant('ann'))
    const refused = await session.accessToken('ann')
    const fresh = grant('ann')
    await session.adopt(fresh)
    expect(await session.requireSignIn('ann', refused)).toBe(false)
    expect(session.signInNeeded).toBe(false)
    expect(await session.accessToken('ann')).toBe(fresh.access_token)
    expect(await session.requireSignIn('ann', fresh.access_token)).toBe(true)
    expect(session.signInNeeded).toBe(true)
  })

  it('keeps a database generation that changed while somebody signed in again', async () => {
    const { session, deps } = setup()
    await session.adopt(grant('ann'))
    session.useGeneration('ann', 0)
    const set = deps.tokens.set
    deps.tokens.set = async (value) => {
      await set(value)
      new Session(deps).useGeneration('ann', 1, 'partly') // another tab replaced a damaged file
    }
    await session.adopt(grant('ann'))
    expect(session.account).toMatchObject({ generation: 1, queueLost: 'partly' })
  })

  describe('links by email', () => {
    const REDIRECT = 'https://app.test/auth/callback'
    const sent = (backend: ReturnType<typeof fakeBackend>) => backend.authBodies.at(-1)!

    it('signs in with the code of a link, and returns where the person was going', async () => {
      const { session, backend, deps } = setup()
      await session.sendLink('ann@example.com', REDIRECT, '/invite/abc')
      expect(backend.calls.at(-1)).toBe(`/auth/v1/otp?redirect_to=${encodeURIComponent(REDIRECT)}`)
      expect(sent(backend)).toMatchObject({
        email: 'ann@example.com',
        create_user: false,
        code_challenge_method: 's256',
      })
      const { code_challenge: challenge } = sent(backend)

      // The link opens in another tab.
      expect(await new Session(deps).finishLink('the-code')).toBe('/invite/abc')
      expect(backend.calls.at(-1)).toBe('/auth/v1/token?grant_type=pkce')
      const { auth_code, code_verifier } = sent(backend)
      expect(auth_code).toBe('the-code')
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code_verifier))
      expect(challenge).toBe(Buffer.from(digest).toString('base64url'))
      expect(session.account?.userId).toBe('ann')
      expect([...Array(deps.storage.length).keys()].map((i) => deps.storage.key(i))).toEqual([
        'graphbrain.account',
      ])
    })

    it('does not tell whether an address has an account', async () => {
      const { session, backend } = setup()
      backend.otp = () => ({ status: 422, body: { error_code: 'otp_disabled' } })
      await expect(session.sendLink('nobody@example.com', REDIRECT, '/')).resolves.toBeUndefined()
      backend.otp = () => ({ status: 429, body: { error_code: 'over_email_send_rate_limit' } })
      await expect(session.sendLink('ann@example.com', REDIRECT, '/')).rejects.toThrow()
    })

    it('says so when the link was asked for in another browser, or is an older one', async () => {
      const { session, backend } = setup()
      await expect(session.finishLink('code')).rejects.toBeInstanceOf(LinkError)
      expect(backend.calls).toEqual([])
      await session.sendLink('ann@example.com', REDIRECT, '/')
      backend.refresh = () => ({ status: 400, body: { error_code: 'bad_code_verifier' } })
      await expect(session.finishLink('code')).rejects.toBeInstanceOf(LinkError)
      backend.refresh = () => ({ status: 200, body: grant('ann') })
      await expect(session.finishLink('newest')).resolves.toBe('/')
    })
  })

  it('signs up, and signs in at once when the address needs no confirmation', async () => {
    const { session, backend } = setup()
    const person = { email: 'ann@example.com', password: 'long enough', fullName: 'Ann Lee' }
    expect(await session.signUp(person, 'https://app.test/auth/callback', '/')).toBe('signed_in')
    expect(backend.authBodies.at(-1)).toMatchObject({
      email: person.email,
      password: person.password,
      data: { full_name: 'Ann Lee' },
    })
    expect(session.account?.userId).toBe('ann')
  })

  it('waits for the link when the address has to be confirmed', async () => {
    const { session, backend } = setup()
    backend.signup = () => ({ status: 200, body: { id: 'ann', email: 'ann@example.com' } })
    const person = { email: 'ann@example.com', password: 'long enough', fullName: 'Ann Lee' }
    expect(await session.signUp(person, 'https://app.test/auth/callback', '/invite/x')).toBe(
      'confirm_email',
    )
    expect(session.account).toBeNull()
    expect(await session.finishLink('code')).toBe('/invite/x')
  })

  it('leaves nothing behind when cleared, also offline', async () => {
    const { session, deps } = setup()
    await session.adopt(grant('ann'))
    deps.fetch = async () => {
      throw new TypeError('Failed to fetch')
    }
    await session.clear()
    expect(session.account).toBeNull()
    expect(await deps.tokens.get()).toBeNull()
    expect(deps.storage.length).toBe(0)
  })

  it.each(['get', 'clear'] as const)('signs out although the token store cannot %s', async (method) => {
    const { session, deps, backend } = setup()
    await session.adopt(grant('ann'))
    const works = deps.tokens[method]
    deps.tokens[method] = async () => {
      throw new Error('the keychain is locked')
    }
    const changed = vi.fn()
    session.subscribe(changed)
    expect(await session.clear(['a.db'])).toBe(true)
    expect(session.account).toBeNull()
    expect(session.filesToDelete).toEqual(['a.db'])
    expect(changed).toHaveBeenCalled()
    // The server ends the session, so tokens that stay behind are soon worth nothing.
    if (method === 'clear') expect(backend.calls.at(-1)).toContain('/logout')

    Object.assign(deps.tokens, { [method]: works })
    await session.clearLeftTokens()
    expect(await deps.tokens.get()).toBeNull()
  })

  it('never takes the tokens of somebody who is signed in for ones that were left', async () => {
    const { session, deps } = setup()
    await session.adopt(grant('ann'))
    await session.clearLeftTokens()
    expect(await deps.tokens.get()).toContain('ann')
    deps.storage.setItem('graphbrain.account', 'broken') // they tell whose device this is
    await session.clearLeftTokens()
    expect(await deps.tokens.get()).toContain('ann')
  })

  it('asks for a new sign-in although refused tokens cannot be deleted', async () => {
    const { session, deps, backend, clock } = setup()
    await session.adopt(grant('ann'))
    clock.now += 2 * 60 * 60 * 1000
    backend.refresh = () => ({ status: 400, body: {} })
    deps.tokens.clear = async () => {
      throw new Error('the disk is full')
    }
    await expect(session.accessToken('ann')).rejects.toBeInstanceOf(SignInNeededError)
    expect(session.signInNeeded).toBe(true)
  })
})
