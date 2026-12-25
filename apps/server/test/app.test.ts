import { generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { createTokenVerifier } from '../src/auth'
import { toApiError } from '../src/errors'
import { APP_URL, DESKTOP_ORIGIN, testApp } from './helpers/app'
import { createUser, sql, supabaseUrl, uniqueEmail } from './helpers/db'

afterAll(() => sql.end())

const { app, call } = testApp()
let user: Awaited<ReturnType<typeof createUser>>
beforeAll(async () => {
  user = await createUser(uniqueEmail())
})

describe('access tokens', () => {
  const verify = createTokenVerifier(supabaseUrl)
  const swapPart = (index: number, change: (json: Record<string, unknown>) => void) => {
    const parts = user.token.split('.')
    const json = JSON.parse(Buffer.from(parts[index]!, 'base64url').toString())
    change(json)
    parts[index] = Buffer.from(JSON.stringify(json)).toString('base64url')
    return parts.join('.')
  }

  it('accepts one issued by Supabase', async () => {
    expect(await verify(user.token)).toEqual({ userId: user.id })
  })

  it('refuses changed, unsigned and foreign ones', async () => {
    const { privateKey } = await generateKeyPair('ES256')
    const foreign = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(`${supabaseUrl}/auth/v1`)
      .setAudience('authenticated')
      .setSubject(user.id)
      .setExpirationTime('1h')
      .sign(privateKey)
    const secret = new TextEncoder().encode('super-secret-jwt-token-with-at-least-32-characters-long')
    const symmetric = await new SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(`${supabaseUrl}/auth/v1`)
      .setAudience('authenticated')
      .setSubject(user.id)
      .setExpirationTime('1h')
      .sign(secret)
    const tokens = [
      'nonsense',
      swapPart(1, (claims) => (claims.sub = '00000000-0000-4000-8000-000000000000')),
      swapPart(0, (header) => (header.alg = 'none')),
      foreign,
      symmetric,
    ]
    for (const token of tokens) expect(await verify(token), token).toBeNull()
  })

  it('refuses an expired one', async () => {
    const later = createTokenVerifier(supabaseUrl, () => new Date(Date.now() + 2 * 3600_000))
    expect(await later(user.token)).toBeNull()
  })

  it('refuses one from another project', async () => {
    // Same keys, reached under another name, so only the issuer differs.
    const other = createTokenVerifier(supabaseUrl.replace('127.0.0.1', 'localhost'))
    expect(await other(user.token)).toBeNull()
  })

  it.each([
    ['POST', '/orgs'],
    ['POST', '/orgs/x/invitations'],
    ['DELETE', '/orgs/x/invitations/x'],
    ['POST', '/invitations/x/accept'],
    ['PATCH', '/orgs/x/members/x/role'],
    ['POST', '/orgs/x/members/x/deactivate'],
    ['POST', '/sync/transactions'],
  ])('%s %s needs one', async (method, path) => {
    for (const token of [null, 'nonsense']) {
      const res = await call(method, path, token)
      expect(res).toMatchObject({ status: 401, body: { code: 'unauthorized' } })
    }
  })

  it('answers 503, not 401, when the keys cannot be fetched', async () => {
    const down = testApp({ verifyToken: createTokenVerifier('http://127.0.0.1:1') })
    const res = await down.call('POST', '/orgs', user.token, {})
    expect(res).toMatchObject({ status: 503, body: { code: 'unavailable' } })
  })
})

describe('errors', () => {
  it('have a code and a message for an unknown route', async () => {
    expect(await call('GET', '/nowhere')).toEqual({
      status: 404,
      body: { code: 'not_found', message: expect.any(String) },
    })
  })

  it('answer a body that is not JSON with 400', async () => {
    const res = await app.request('/orgs', {
      method: 'POST',
      headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' },
      body: '{',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'invalid' })
  })

  it('answer text the database cannot store with 400', async () => {
    const error = await sql`select ${'a\u0000'}::text`.catch((e: unknown) => e)
    expect(toApiError(error)).toMatchObject({ status: 400, code: 'invalid' })
  })

  it('answer 503 when the database is unreachable', async () => {
    const dead = postgres('postgresql://postgres:postgres@127.0.0.1:1/postgres')
    const res = await testApp({ sql: dead }).call('GET', '/invitations/x')
    expect(res).toMatchObject({ status: 503, body: { code: 'unavailable' } })
    expect(JSON.stringify(res.body)).not.toContain('127.0.0.1')
  })
})

describe('CORS', () => {
  const preflight = (origin: string) =>
    app.request('/orgs', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'PATCH',
        'access-control-request-headers': 'authorization,content-type,x-client-schema',
      },
    })

  it.each([APP_URL, DESKTOP_ORIGIN])('allows %s', async (origin) => {
    const { headers } = await preflight(origin)
    expect(headers.get('access-control-allow-origin')).toBe(origin)
    expect(headers.get('access-control-allow-methods')).toContain('PATCH')
    expect(headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization')
    const res = await app.request('/invitations/x', { headers: { origin } })
    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it.each(['https://evil.example.com', `${APP_URL}.evil.com`, 'app://other', 'null'])(
    'does not allow %s',
    async (origin) => {
      expect((await preflight(origin)).headers.get('access-control-allow-origin')).toBeNull()
      const res = await app.request('/invitations/x', { headers: { origin } })
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    },
  )
})
