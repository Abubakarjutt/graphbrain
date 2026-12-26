import { expect, it } from 'vitest'
import { parseDeepLink } from './deepLink'

const TOKEN = 'abcDEF123-_'.repeat(4).slice(0, 43)
const CODE = '3f0c7b0e-8a3e-4f43-9d0c-0123456789ab'

it.each([
  [`graphbrain://invite/${TOKEN}`, `/invite/${TOKEN}`],
  [`graphbrain://invite/${TOKEN}/`, `/invite/${TOKEN}`],
  [`graphbrain://auth/callback?code=${CODE}`, `/auth/callback?code=${CODE}`],
  [`graphbrain://auth/callback?code=${CODE}&next=//evil.com#x`, `/auth/callback?code=${CODE}`],
  [
    'graphbrain://auth/callback?error=access_denied&error_code=otp_expired&error_description=Call+555#error=x',
    '/auth/callback?error_code=otp_expired',
  ],
])('accepts %s', (link, path) => {
  expect(parseDeepLink(link)).toBe(path)
})

it.each([
  '',
  'graphbrain://',
  'graphbrain://invite/',
  'graphbrain://invite/short',
  `graphbrain://invite/${TOKEN}x`,
  `graphbrain://invite/${TOKEN}?next=/x`,
  `graphbrain://invite/${TOKEN}/accept`,
  `graphbrain://invite/${TOKEN}\n`,
  `graphbrain://invite/../${TOKEN}`,
  `graphbrain://user@invite/${TOKEN}`,
  `graphbrain://invite:80/${TOKEN}`,
  `https://invite/${TOKEN}`,
  `app://graphbrain/invite/${TOKEN}`,
  'graphbrain://settings/',
  'graphbrain://auth/callback',
  'graphbrain://auth/callback?',
  'graphbrain://auth/callback?code=',
  `graphbrain://auth/callback?code=${CODE}&code=other`,
  `graphbrain://auth/callback?code=${CODE}&error_code=x`,
  'graphbrain://auth/callback?code=a/../b',
  'graphbrain://auth/callback?code=a%26next%3Dx',
  'graphbrain://auth/callback?error_code=%3Cb%3E',
  'graphbrain://auth/callback?access_token=a&refresh_token=b',
  'graphbrain://auth/callback#access_token=a&refresh_token=b',
  `graphbrain://auth/other?code=${CODE}`,
  `graphbrain://auth/callback?code=${CODE}&x=${'y'.repeat(2048)}`,
])('rejects %s', (link) => {
  expect(parseDeepLink(link)).toBeNull()
})
