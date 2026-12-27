import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer, request as forward } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { cable, STACK } from './stack'

const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
}
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

/**
 * The app on a web address of its own, with an API that allows it, so that a test can publish
 * versions and pull out every cable without touching other tests.
 */
export async function site() {
  const folder = await mkdtemp(join(tmpdir(), 'graphbrain-site-'))
  let published = ''
  let plugged = true
  let tooOld = false
  let workerHeld: Promise<void> | undefined
  const missing = new Set<string>()
  const wrong = new Set<string>()
  const requests: string[] = []
  let policy = ''
  const web = createServer(async (request, response) => {
    if (!plugged) return request.socket.destroy()
    response.setHeader('content-security-policy', policy)
    const { pathname } = new URL(request.url!, 'http://site')
    requests.push(pathname)
    if (pathname === '/sw.js') await workerHeld
    if (pathname.startsWith('/api/')) {
      return response.writeHead(200, { 'content-type': 'application/json' }).end('{"secret":"of one person"}')
    }
    // As a proxy does that keeps an error page, for a year.
    if (wrong.has(pathname)) {
      const headers = { 'content-type': TYPES[extname(pathname)], 'cache-control': 'public, max-age=31536000, immutable' }
      return response.writeHead(200, headers).end('not this')
    }
    const file = missing.has(pathname) ? null : await readFile(join(published, pathname)).catch(() => null)
    if (file) return response.writeHead(200, { 'content-type': TYPES[extname(pathname)] }).end(file)
    if (pathname.startsWith('/assets/')) return response.writeHead(404).end()
    response.writeHead(200, { 'content-type': 'text/html' }).end(await readFile(join(published, 'index.html')))
  }).listen(0, '127.0.0.1')
  await once(web, 'listening')
  const url = `http://127.0.0.1:${(web.address() as AddressInfo).port}`

  const port = await freePort()
  const api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: here('../../server'),
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      DATABASE_URL: STACK.databaseUrl,
      SUPABASE_URL: STACK.supabaseUrl,
      SUPABASE_SECRET_KEY: STACK.secretKey,
      SMTP_URL: STACK.smtpUrl,
      MAIL_FROM: 'Graphbrain <invites@example.com>',
      APP_URL: url,
      PORT: String(port),
    },
  })
  await once(api.stdout, 'data')
  /** In front of the API, to refuse uploads as it does once it no longer knows this version. */
  const front = createServer((request, response) => {
    if (tooOld && request.method === 'POST' && request.url === '/sync/transactions') {
      request.resume()
      return response.writeHead(426, { 'access-control-allow-origin': url }).end()
    }
    const { method, headers, url: path } = request
    const onward = forward({ host: '127.0.0.1', port, method, headers, path }, (answer) => {
      response.writeHead(answer.statusCode!, answer.headers)
      answer.pipe(response)
    })
    onward.on('error', () => response.destroy())
    request.pipe(onward)
  }).listen(0, '127.0.0.1')
  await once(front, 'listening')
  const apiUrl = `http://127.0.0.1:${(front.address() as AddressInfo).port}`
  const services = await Promise.all([STACK.supabaseUrl, apiUrl, STACK.powerSyncUrl].map((target) => cable(target)))
  // As "Hosting the web app" in docs/superpowers/notes/stage-1-proofs.md asks for.
  policy = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "manifest-src 'self'",
    `connect-src 'self' ${services.map((one) => one.url).join(' ')} ${services[2]!.url.replace('http', 'ws')}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
  Object.assign(process.env, {
    VITE_SUPABASE_URL: services[0]!.url,
    VITE_SUPABASE_PUBLISHABLE_KEY: STACK.publishableKey,
    VITE_API_URL: services[1]!.url,
    VITE_POWERSYNC_URL: services[2]!.url,
  })

  const self = {
    url,
    /** What the web server was asked for. */
    requests,
    /** Files that the web server lost. */
    missing,
    /** Files in whose place it sends something else, which browsers may keep. */
    wrong,
    /** Lets requests for the service worker wait, until the function that it returns is called. */
    holdWorker() {
      let release = () => {}
      workerHeld = new Promise((resolve) => (release = resolve))
      return release
    },
    /** Whether the API answers uploads with 426. */
    set tooOld(value: boolean) {
      tooOld = value
    },
    /** Of the version that is published. */
    assets: async () => (await readdir(join(published, 'assets'))).map((name) => `/assets/${name}`),
    /** In place of the published service worker. */
    publishEmergencyWorker: () => cp(here('../emergency/sw.js'), join(published, 'sw.js')),
    /**
     * Builds and serves a version, and no longer the one before. It is in `<html data-release>`.
     * With `throws` the app fails while it loads. Its database worker has another address too, as after an update of the PowerSync SDK.
     */
    async publish(release: string, { throws = false } = {}) {
      const outDir = join(folder, release)
      await build({
        root: here('..'),
        configFile: here('../vite.config.ts'),
        logLevel: 'error',
        build: { outDir, emptyOutDir: true },
        worker: {
          format: 'es',
          plugins: () => [{ name: 'release', renderChunk: (code) => `${code}\n;self.release = '${release}'` }],
        },
        plugins: [
          {
            name: 'release',
            transform: (code, id) =>
              id.endsWith('/src/main.ts')
                ? `document.documentElement.dataset.release = '${release}'\n${code}`
                : throws && id.endsWith('/src/start.tsx')
                  ? `throw new Error('broken release')\n${code}`
                  : null,
          },
        ],
      })
      published = outDir
    },
    /** The API, signing in and sync, but not the web server. */
    unplugServices: () => services.forEach((one) => one.unplug()),
    unplug() {
      self.unplugServices()
      plugged = false
      web.closeAllConnections()
    },
    plug() {
      plugged = true
      services.forEach((one) => one.plug())
    },
    async close() {
      services.forEach((one) => one.close())
      front.close()
      front.closeAllConnections()
      web.close()
      web.closeAllConnections()
      api.kill()
      await rm(folder, { recursive: true, force: true })
    },
  }
  await self.publish('one')
  return self
}

export type Site = Awaited<ReturnType<typeof site>>
