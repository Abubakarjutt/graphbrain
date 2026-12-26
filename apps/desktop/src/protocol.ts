import { readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'

export const SCHEME = 'app'
const HOST = 'graphbrain'
/** The API allows this origin: DESKTOP_ORIGIN in apps/server. */
export const ORIGIN = `${SCHEME}://${HOST}`

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
}

/** Whether an address is a page of this app, and not only looks like one. */
export function isAppUrl(address: string): boolean {
  if (!URL.canParse(address)) return false
  const { protocol, host, username, password } = new URL(address)
  return protocol === `${SCHEME}:` && host === HOST && !username && !password
}

/** The files of the client build, by the path they are served at. */
export function listFiles(root: string): Map<string, string> {
  const files = new Map<string, string>()
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue // also not a symbolic link, which could lead elsewhere
    const file = join(entry.parentPath, entry.name)
    files.set(`/${relative(root, file).split(sep).join('/')}`, file)
  }
  return files
}

/**
 * The file for an address, or null. Only files that were listed are found, so no address can
 * lead out of the build, however it is written. Paths of the app's own pages get index.html.
 */
export function findFile(address: string, files: Map<string, string>): string | null {
  if (!isAppUrl(address)) return null
  const { pathname } = new URL(address)
  const file = files.get(pathname)
  if (file) return file
  // A page has no extension. Encoded dots and slashes are attempts to climb out.
  if (pathname.startsWith('/assets/') || /[.\\]|%(?:2e|2f|5c|00)/i.test(pathname)) return null
  return files.get('/index.html') ?? null
}

/** `servers`: the addresses that the client was built for. */
export function contentSecurityPolicy(servers: string[]): string {
  const origins = [...new Set(servers.map((server) => new URL(server).origin))]
  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'", // SQLite
    "worker-src 'self' blob:",
    "style-src 'self'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "manifest-src 'self'",
    `connect-src 'self' ${origins.join(' ')}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** Answers `app://` from the client build. */
export function serveClient(root: string, policy: string) {
  const files = listFiles(root)
  return async ({ method, url }: Pick<Request, 'method' | 'url'>): Promise<Response> => {
    const headers: Record<string, string> = {
      'content-security-policy': policy,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    }
    if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405, headers })
    const file = findFile(url, files)
    if (!file) return new Response(null, { status: 404, headers })
    headers['content-type'] = TYPES[extname(file)] ?? 'application/octet-stream'
    return new Response(method === 'HEAD' ? null : new Uint8Array(await readFile(file)), { headers })
  }
}
