/*
 * Keeps the files of the app on the device, so that it starts offline. Only the files that the
 * build lists are ever stored, each checked against its hash. Everything else, such as the API,
 * signing in, sync and photos, passes by here untouched: nobody's data is in these caches.
 *
 * build/serviceWorker.ts puts the list in and writes this to /sw.js. It cannot import anything.
 */
declare const self: ServiceWorkerGlobalScope
/** Paths and their integrity. The page itself is `/`. */
declare const FILES: Record<string, string>
declare const VERSION: string

const PREFIX = 'graphbrain-shell-'
const CACHE = PREFIX + VERSION
/** So that a tab of an older version still finds the files that it has not loaded yet. */
const OLDER_VERSIONS_KEPT = 2

/** Their names change with their content. */
const isHashed = (path: string) => path.startsWith('/assets/')

self.addEventListener('install', (event) => {
  // One missing or wrong file fails all of it. The version before then stays in use.
  event.waitUntil(
    (async () => {
      const existed = await caches.has(CACHE)
      const cache = await caches.open(CACHE)
      const results = await Promise.allSettled(
        Object.entries(FILES).map(async ([path, integrity]) => {
          const had = isHashed(path) ? await caches.match(path, { ignoreVary: true }) : undefined
          await cache.put(path, had ?? (await download(path, integrity)))
        }),
      )
      const failed = results.find((result) => result.status === 'rejected')
      if (!failed) return
      // An older version that comes back can still be in use by a tab.
      if (!existed) await caches.delete(CACHE)
      throw failed.reason
    })(),
  )
})

async function download(path: string, integrity: string) {
  const get = async (cache: RequestCache) => {
    const response = await fetch(path, { integrity, cache, redirect: 'error' })
    if (!response.ok) throw new Error(`${path} answered ${response.status}`)
    return response
  }
  // The browser may have kept a wrong answer, and for a year.
  return get(isHashed(path) ? 'default' : 'no-cache').catch(() => get('reload'))
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // In the order in which they were made. Later ones belong to a version that is still coming.
      const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX))
      const older = names.slice(0, Math.max(0, names.indexOf(CACHE)))
      await Promise.all(older.slice(0, -OLDER_VERSIONS_KEPT).map((name) => caches.delete(name)))
      // The first visit loaded without this worker, and may go offline before the next one.
      await self.clients.claim()
    })(),
  )
})

// A new version waits until the page asks for it: src/lib/update.ts.
self.addEventListener('message', (event) => {
  if (event.data === 'activate') event.waitUntil(self.skipWaiting())
  if (event.data === 'version?') event.ports[0]?.postMessage(VERSION)
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  // The app decides itself what an address shows. The address, which can hold a token, is not stored.
  const path = Object.hasOwn(FILES, url.pathname) ? url.pathname : request.mode === 'navigate' ? '/' : null
  if (path) event.respondWith(stored(path, request))
  else if (isHashed(url.pathname)) event.respondWith(ofOlderVersion(url.pathname, request))
})

/** The network only when the browser deleted the cache. */
async function stored(path: string, request: Request) {
  const cache = await caches.open(CACHE)
  return (await cache.match(path, { ignoreVary: true })) ?? fetch(request)
}

async function ofOlderVersion(path: string, request: Request) {
  return (await caches.match(path, { ignoreVary: true })) ?? fetch(request)
}
