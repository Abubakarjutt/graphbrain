import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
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
  const missing = new Set<string>()
  const requests: string[] = []
  const web = createServer(async (request, response) => {
    if (!plugged) return request.socket.destroy()
    const { pathname } = new URL(request.url!, 'http://site')
    requests.push(pathname)
    if (pathname.startsWith('/api/')) {
      return response.writeHead(200, { 'content-type': 'application/json' }).end('{"secret":"of one person"}')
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
      SMTP_URL: STACK.smtpUrl,
      MAIL_FROM: 'Graphbrain <invites@example.com>',
      APP_URL: url,
      PORT: String(port),
    },
  })
  await once(api.stdout, 'data')
  const services = await Promise.all([STACK.supabaseUrl, `http://127.0.0.1:${port}`, STACK.powerSyncUrl].map(cable))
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
    /**
     * Builds and serves a version, and no longer the one before. It is in `<html data-release>`.
     * Its database worker has another address too, as after an update of the PowerSync SDK.
     */
    async publish(release: string) {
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
              id.endsWith('/src/main.tsx') ? `document.documentElement.dataset.release = '${release}'\n${code}` : null,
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
