/** Where a link from an email comes back to. */
export const callbackUrl = () => `${location.origin}/auth/callback`

/** A path of this app, or the start page for anything else: `next` comes from the address. */
export function safePath(next: string | null | undefined): string {
  if (!next?.startsWith('/')) return '/'
  const url = new URL(next, 'http://app.invalid')
  return url.origin === 'http://app.invalid' ? url.pathname + url.search : '/'
}

export const withNext = (path: string, next: string) =>
  next === '/' ? path : `${path}?next=${encodeURIComponent(next)}`
