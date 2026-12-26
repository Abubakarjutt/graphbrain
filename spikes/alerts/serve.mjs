// Serves the page on 127.0.0.1, which browsers treat as a secure context. `npm run serve` to try by hand.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export function serve(port = 0) {
  const server = createServer(async ({ url }, response) => {
    const name = url === '/page.js' ? 'page.js' : 'page.html'
    response.setHeader('content-type', name.endsWith('js') ? 'text/javascript' : 'text/html; charset=utf-8')
    response.end(await readFile(new URL(name, import.meta.url)))
  })
  return new Promise((done) => server.listen(port, '127.0.0.1', () => done(server)))
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await serve(55388)
  console.log('http://127.0.0.1:55388/')
}
