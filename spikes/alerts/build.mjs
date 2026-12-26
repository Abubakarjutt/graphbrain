/*
 * A test build of the Mac app, in ./stage, without touching apps/desktop. The main process is
 * the shipped one, built from its source with 'notifications' added to ALLOWED on the way
 * (`node build.mjs asis` leaves it as shipped). The client is this folder's page. Packaged with
 * the shipped electron-builder.yml, but under another name and id, and without graphbrain://.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from '../../node_modules/vite/dist/node/index.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const desktop = fileURLToPath(new URL('../../apps/desktop/', import.meta.url))
const stage = `${here}stage/`
const asis = process.argv[2] === 'asis'
rmSync(stage, { recursive: true, force: true })
mkdirSync(`${stage}dist/client`, { recursive: true })

const LINE = "new Set(['persistent-storage', 'clipboard-sanitized-write'])"
let patched = false
await build({
  configFile: false,
  root: desktop,
  define: { SERVERS: JSON.stringify(['http://127.0.0.1:55388']), TEST_BUILD: 'true' },
  plugins: [
    {
      name: 'allow-notifications',
      enforce: 'pre',
      transform(code, id) {
        if (asis || !id.endsWith('/src/main.ts')) return null
        if (!code.includes(LINE)) throw new Error('main.ts has changed: ALLOWED not found')
        patched = true
        return code.replace(LINE, LINE.replace('])', ", 'notifications'])"))
      },
    },
  ],
  build: {
    ssr: true,
    target: 'node24',
    outDir: `${stage}dist`,
    emptyOutDir: false,
    rolldownOptions: {
      input: { main: `${desktop}src/main.ts`, preload: `${desktop}src/preload.ts` },
      external: ['electron'],
      output: { format: 'cjs', entryFileNames: '[name].cjs' },
    },
  },
})
if (!asis && !patched) throw new Error('not patched')

cpSync(`${here}page.html`, `${stage}dist/client/index.html`)
cpSync(`${here}page.js`, `${stage}dist/client/page.js`)
cpSync(`${desktop}afterPack.mjs`, `${stage}afterPack.mjs`)
writeFileSync(`${stage}package.json`, JSON.stringify({ name: 'graphbrain-alerts', version: '0.0.0', main: 'dist/main.cjs' }))
const config = readFileSync(`${desktop}electron-builder.yml`, 'utf8')
  .replace('appId: com.graphbrain.app', 'appId: com.graphbrain.alertsproof')
  .replace('productName: Graphbrain', 'productName: GraphbrainAlertsProof')
  .replace(/protocols:\n(?:  .*\n)+/, '')
  .replace(/^  icon: .*\n/m, '')
if (config.includes('schemes')) throw new Error('the scheme is still there')
writeFileSync(`${stage}electron-builder.yml`, config)
execFileSync(
  `${desktop}node_modules/.bin/electron-builder`,
  ['--projectDir', stage, '--mac', '--publish', 'never', '-c.electronFuses.enableNodeCliInspectArguments=true'],
  { cwd: stage, stdio: 'inherit' },
)
