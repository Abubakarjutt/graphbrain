import { open, readFile, rename, rm } from 'node:fs/promises'

/** The part of Electron's `safeStorage` that is used. On a Mac its key is in the Keychain. */
export type Encryption = {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

/** Much more than the tokens of one sign-in. */
const MAX_LENGTH = 64 * 1024

/** Keeps the client's tokens as one opaque string, on disk only encrypted. */
export function createTokenStore(file: string, encryption: Encryption) {
  const temporary = `${file}.new`
  let last: Promise<unknown> = Promise.resolve()
  /** One at a time, in the order they were asked for. */
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = last.then(fn)
    last = result.catch(() => {})
    return result
  }

  /** Rather no sign-in than one that anybody can read. */
  async function needEncryption() {
    if (!(await encryption.isAsyncEncryptionAvailable())) {
      throw new Error('The Keychain is not available.')
    }
  }

  async function write(value: string) {
    const bytes = await encryption.encryptStringAsync(value)
    // Complete or not at all, also when the Mac stops in the middle.
    const handle = await open(temporary, 'w', 0o600)
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, file)
  }

  return {
    /** Null when there is none, or it cannot be decrypted any more: they have to sign in again. */
    get: () =>
      inTurn(async (): Promise<string | null> => {
        const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (!bytes) return null
        // Throws, so that the client tries again later: a locked Keychain is not a sign-out.
        await needEncryption()
        const decrypted = await encryption.decryptStringAsync(bytes).catch(() => null)
        if (!decrypted) return null
        if (decrypted.shouldReEncrypt) await write(decrypted.result).catch(() => {})
        return decrypted.result
      }),

    /** `value` comes from the page. */
    set: (value: unknown) =>
      inTurn(async () => {
        if (typeof value !== 'string' || value.length > MAX_LENGTH) throw new Error('Not a token.')
        await needEncryption()
        await write(value)
      }),

    /** Needs no Keychain. */
    clear: () =>
      inTurn(async () => {
        await Promise.all([file, temporary].map((path) => rm(path, { force: true })))
      }),
  }
}
