import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { transformWithOxc, type Plugin } from 'vite'

const SOURCE = new URL('../src/worker/sw.ts', import.meta.url)
/** SQLite with encryption, which this app does not use, and which is most of the megabytes. */
const LEFT_OUT = /(^sw\.js|\.map|\/mc-wa-sqlite[^/]*)$/

const hash = (content: string | Uint8Array, encoding: 'base64' | 'hex') =>
  createHash('sha256').update(content).digest(encoding)

/**
 * Writes `sw.js`, with the list of all files of the build and their hashes. Every build that
 * changes a file gives another `sw.js`, which is how browsers notice a new version.
 */
export function serviceWorker(): Plugin {
  let directory = ''
  return {
    name: 'graphbrain-service-worker',
    apply: 'build',
    configResolved: (config) => void (directory = resolve(config.root, config.build.outDir)),
    // Not generateBundle: by now public/ is copied too, and index.html has its final text.
    async writeBundle() {
      const entries = await readdir(directory, { recursive: true, withFileTypes: true })
      const paths = entries
        .filter((entry) => entry.isFile())
        .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .filter((path) => !LEFT_OUT.test(path))
        .sort()
      const { code } = await transformWithOxc(await readFile(SOURCE, 'utf8'), 'sw.ts', { sourcemap: false })
      const contents = new Map<string, Uint8Array>()
      for (const path of paths) contents.set(path, await readFile(join(directory, path)))

      const all = [code, ...[...contents].flatMap(([path, content]) => [path, hash(content, 'hex')])]
      const version = hash(JSON.stringify(all), 'hex').slice(0, 16)
      // So that a page can tell which version it is: src/lib/update.ts.
      const page = contents.get('index.html')
      if (page) {
        const html = Buffer.from(page).toString().replace('<head>', `<head>\n    <meta name="version" content="${version}" />`)
        await writeFile(join(directory, 'index.html'), html)
        contents.set('index.html', Buffer.from(html))
      }

      const files: Record<string, string> = {}
      for (const [path, content] of contents) {
        // Asked for as `/`, because some hosts redirect /index.html, and a redirect cannot answer a navigation.
        files[path === 'index.html' ? '/' : `/${path}`] = `sha256-${hash(content, 'base64')}`
      }
      const list = `const FILES = ${JSON.stringify(files)}\nconst VERSION = '${version}'\n`
      await writeFile(join(directory, 'sw.js'), list + code)
    },
  }
}
