import { createMiddleware } from 'hono/factory'
import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { ApiError, unauthorized } from './errors'

/** The signed-in user, or null when the token is not valid. Throws when that cannot be checked. */
export type VerifyToken = (token: string) => Promise<{ userId: string } | null>

export type AuthEnv = { Variables: { userId: string } }

/**
 * Checks Supabase access tokens against the project's public keys, which are
 * fetched once and cached. Projects that still sign with the legacy shared
 * secret (HS256) publish no key, so their tokens are refused.
 */
export function createTokenVerifier(supabaseUrl: string, now?: () => Date): VerifyToken {
  const issuer = `${supabaseUrl}/auth/v1`
  const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`))
  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer,
        audience: 'authenticated',
        algorithms: ['ES256', 'RS256'],
        requiredClaims: ['sub', 'exp'],
        currentDate: now?.(),
      })
      return payload.role === 'authenticated' && payload.sub ? { userId: payload.sub } : null
    } catch (error) {
      const { code } = error as { code?: string }
      const aboutToken =
        /^ERR_(JWT|JWS|JOSE_ALG|JOSE_NOT_SUPPORTED)/.test(code ?? '') ||
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWKSMultipleMatchingKeys
      if (aboutToken) return null
      throw error
    }
  }
}

/** Lets only signed-in users through and sets `userId`. */
export const requireUser = (verifyToken: VerifyToken) =>
  createMiddleware<AuthEnv>(async (c, next) => {
    const token = /^Bearer (\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1]
    if (!token) throw unauthorized()
    const user = await verifyToken(token).catch((error: unknown) => {
      // Not a 401: that would send people to the sign-in screen during an outage.
      console.error('Cannot check access tokens:', error)
      throw new ApiError(503, 'unavailable', 'Sign-in cannot be checked right now. Try again.')
    })
    if (!user) throw unauthorized()
    c.set('userId', user.userId)
    await next()
  })
