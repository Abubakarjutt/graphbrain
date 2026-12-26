/** Where a link from an email comes back to. */
export const callbackUrl = () =>
  window.desktop ? 'graphbrain://auth/callback' : `${location.origin}/auth/callback`

/** A path of this app, or the start page for anything else: `next` comes from the address. */
export function safePath(next: string | null | undefined): string {
  if (!next?.startsWith('/') || !URL.canParse(next, 'http://app.invalid')) return '/'
  const url = new URL(next, 'http://app.invalid')
  if (url.origin !== 'http://app.invalid') return '/'
  // `/.//x` ends up as `//x`, which a browser takes for another host.
  return url.pathname.startsWith('//') ? '/' : url.pathname + url.search
}

export const withNext = (path: string, next: string) =>
  next === '/' ? path : `${path}?next=${encodeURIComponent(next)}`
