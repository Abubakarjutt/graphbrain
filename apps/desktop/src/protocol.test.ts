import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contentSecurityPolicy, isAppUrl, serveClient } from './protocol'

const POLICY = contentSecurityPolicy(['https://auth.test/x', 'https://api.test', 'https://api.test/'])
let folder: string
let serve: ReturnType<typeof serveClient>

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'graphbrain-protocol-'))
  const root = join(folder, 'client')
  await mkdir(join(root, 'assets'), { recursive: true })
  await writeFile(join(root, 'index.html'), 'the page')
  await writeFile(join(root, 'assets/app.js'), 'the script')
  await writeFile(join(root, 'assets/db.wasm'), 'the database')
  await writeFile(join(folder, 'secret.txt'), 'the secret')
  await symlink(join(folder, 'secret.txt'), join(root, 'assets/link.txt'))
  serve = serveClient(root, POLICY)
})
afterAll(() => rm(folder, { recursive: true }))

const get = (url: string, method = 'GET') => serve({ url, method })

describe('app://', () => {
  it.each([
    ['app://graphbrain/', 'the page', 'text/html; charset=utf-8'],
    ['app://graphbrain/c/halden-works/people/1?x=/../y', 'the page', 'text/html; charset=utf-8'],
    ['app://graphbrain/assets/app.js', 'the script', 'text/javascript; charset=utf-8'],
    ['app://graphbrain/assets/db.wasm', 'the database', 'application/wasm'],
  ])('serves %s with the security policy', async (url, text, type) => {
    const response = await get(url)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(text)
    expect(response.headers.get('content-type')).toBe(type)
    expect(response.headers.get('content-security-policy')).toBe(POLICY)
  })

  it.each([
    'app://graphbrain/../secret.txt',
    'app://graphbrain/assets/../../secret.txt',
    'app://graphbrain/%2e%2e/secret.txt',
    'app://graphbrain/..%2fsecret.txt',
    'app://graphbrain/%2e%2e%2fsecret',
    'app://graphbrain/..%5csecret',
    'app://graphbrain/..\\secret.txt',
    'app://graphbrain//etc/passwd%00',
    'app://graphbrain/assets/link.txt',
    'app://graphbrain/assets/missing',
    'app://graphbrain/sw.js',
    'app://other/index.html',
    'app://user@graphbrain/index.html',
    'app://graphbrain:80/index.html',
    'file:///etc/passwd',
    'not an address',
  ])('has nothing at %s', async (url) => {
    const response = await get(url)
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  })

  it('cannot be written to', async () => {
    expect((await get('app://graphbrain/', 'POST')).status).toBe(405)
  })
})

it('knows its own pages from ones that look like them', () => {
  expect(isAppUrl('app://graphbrain/c/x')).toBe(true)
  for (const url of [
    'app://graphbrain.evil.com/',
    'app://evil/graphbrain',
    'https://graphbrain/',
    'graphbrain://invite/x',
    'javascript:alert(1)',
    'about:blank',
    '',
  ]) {
    expect(isAppUrl(url), url).toBe(false)
  }
})

it('lets the page run only its own scripts and connect only to its servers', () => {
  expect(POLICY).toContain("default-src 'none'")
  expect(POLICY).toContain("script-src 'self' 'wasm-unsafe-eval';")
  expect(POLICY).toContain("connect-src 'self' https://auth.test https://api.test;")
  expect(POLICY).not.toContain('unsafe-inline')
  expect(POLICY).not.toContain("'unsafe-eval'")
})
