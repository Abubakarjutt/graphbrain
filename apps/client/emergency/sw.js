/*
 * For when a release cannot replace itself. Publish this as /sw.js in place of the real one: every
 * browser that opens the app, or has it open, then drops the stored files and loads the app from
 * the web server. It never touches the local database, so changes that wait for upload stay. But
 * it reloads open tabs, without asking: what is typed and not saved is lost, and so are changes
 * that are not uploaded where the browser keeps the database only in memory (`memory_only`).
 * The app does not start offline until the real sw.js is back.
 */
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('graphbrain-shell-')) await caches.delete(name)
      }
      const tabs = await self.clients.matchAll({ type: 'window' })
      await self.registration.unregister()
      await Promise.all(tabs.map((tab) => tab.navigate(tab.url).catch(() => {})))
    })(),
  )
})
