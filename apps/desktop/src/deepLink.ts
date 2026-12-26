/**
 * The path in the client that a `graphbrain://` link leads to, or null for anything but the two
 * known kinds. Any program or web page can open such a link. So it only ever says where to go:
 * the client asks the person before it follows it.
 */
export function parseDeepLink(link: string): string | null {
  if (link.length > 2048) return null
  // The token as apps/server makes it: 32 bytes in base64url.
  const invite = /^graphbrain:\/\/invite\/([\w-]{43})\/?$/.exec(link)
  if (invite) return `/invite/${invite[1]}`

  // From Supabase Auth, which repeats an error after the `#`.
  const auth = /^graphbrain:\/\/auth\/callback\/?\?([^#]*)(?:#.*)?$/.exec(link)
  if (!auth) return null
  const params = new URLSearchParams(auth[1])
  const codes = params.getAll('code')
  const errors = params.getAll('error_code')
  if (codes.length + errors.length !== 1) return null
  // Nothing else is passed on, and never a token: a link must not bring its own sign-in.
  if (codes.length) return /^[\w-]{1,128}$/.test(codes[0]!) ? `/auth/callback?code=${codes[0]}` : null
  return /^[a-z_]{1,64}$/.test(errors[0]!) ? `/auth/callback?error_code=${errors[0]}` : null
}
