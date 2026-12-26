import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createTokenStore } from './tokenStore'

const SECRET = '{"refresh":"very-secret"}'
let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'graphbrain-tokens-'))
})
afterEach(() => rm(folder, { recursive: true }))

/** Stands in for the Keychain. */
function setup() {
  const flip = (bytes: Uint8Array) => Buffer.from(bytes.map((byte) => byte ^ 0x5a))
  /** `denied` is what Electron 45 does with a locked or refused Keychain: it still says "available". */
  const keychain = { available: true, denied: false, readable: true, rotated: false, encrypted: 0 }
  const file = join(folder, 'session.bin')
  const store = createTokenStore(file, {
    isAsyncEncryptionAvailable: async () => keychain.available,
    encryptStringAsync: async (text) => {
      if (keychain.denied) throw new Error('no key')
      keychain.encrypted += 1
      return flip(Buffer.from(text))
    },
    decryptStringAsync: async (bytes) => {
      if (keychain.denied || !keychain.readable) throw new Error('another key')
      return { result: flip(bytes).toString(), shouldReEncrypt: keychain.rotated }
    },
  })
  return { store, keychain, file }
}

it('writes only encrypted bytes, for this user only', async () => {
  const { store, file } = setup()
  expect(await store.get()).toBeNull()
  await store.set(SECRET)
  expect(await readdir(folder)).toEqual(['session.bin'])
  expect(await readFile(file, 'latin1')).not.toMatch(/secret|refresh/)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await store.get()).toBe(SECRET)
})

it('writes nothing at all without a Keychain, and keeps what is there', async () => {
  const { store, keychain } = setup()
  keychain.available = false
  await expect(store.set(SECRET)).rejects.toThrow('keychain-unavailable')
  expect(await readdir(folder)).toEqual([])
  keychain.available = true
  await store.set(SECRET)
  keychain.available = false
  await expect(store.get()).rejects.toThrow('keychain-unavailable') // and not null, which is a sign-out
  keychain.available = true
  expect(await store.get()).toBe(SECRET)
})

it('keeps the file and says why when the Keychain is denied but claims to be available', async () => {
  const { store, keychain } = setup()
  await store.set(SECRET)
  keychain.denied = true
  await expect(store.get()).rejects.toThrow('keychain-unavailable') // null would sign them out
  await expect(store.set('other')).rejects.toThrow('keychain-unavailable')
  expect(await readdir(folder)).toEqual(['session.bin'])
  keychain.denied = false // the app was opened again
  expect(await store.get()).toBe(SECRET)
})

it('has no token when the file cannot be decrypted, and works again after a new one', async () => {
  const { store, keychain, file } = setup()
  await writeFile(file, 'damaged')
  keychain.readable = false
  expect(await store.get()).toBeNull()
  keychain.readable = true
  await store.set(SECRET)
  expect(await store.get()).toBe(SECRET)
})

it('clears without a Keychain, also twice', async () => {
  const { store, keychain, file } = setup()
  await store.set(SECRET)
  await writeFile(`${file}.new`, 'from a crash')
  keychain.available = false
  await store.clear()
  await store.clear()
  expect(await readdir(folder)).toEqual([])
})

it('does what was asked in that order', async () => {
  const { store } = setup()
  const all = [store.set('one'), store.clear(), store.set('two'), store.get()]
  expect((await Promise.all(all)).at(-1)).toBe('two')
})

it('encrypts again after the key was changed', async () => {
  const { store, keychain } = setup()
  await store.set(SECRET)
  keychain.rotated = true
  expect(await store.get()).toBe(SECRET)
  expect(keychain.encrypted).toBe(2)
})

it.each([undefined, null, 1, {}, 'x'.repeat(64 * 1024 + 1)])('refuses what is not a token', async (value) => {
  await expect(setup().store.set(value)).rejects.toThrow('Not a token')
  expect(await readdir(folder)).toEqual([])
})
