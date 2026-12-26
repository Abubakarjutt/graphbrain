import { createStore } from '../data/browser'
import type { TokenStore } from '../data/session'

/** What the preload of the Mac app adds to its pages: apps/desktop/src/preload.ts. */
export type Desktop = {
  getToken(): Promise<string | null>
  setToken(value: string): Promise<void>
  clearToken(): Promise<void>
  /**
   * Gets a path of this app for every `graphbrain://` link, also the one that started the app.
   * It comes again after a reload, until `decided` is called.
   */
  onDeepLink(callback: (path: string, decided: () => void) => void): void
}

declare global {
  interface Window {
    /** Only in the Mac app. */
    desktop?: Desktop
  }
}

/** macOS does not let the app use the Keychain. The app cannot ask again before it is restarted. */
export class KeychainError extends Error {
  constructor() {
    super(
      'Graphbrain cannot use the Keychain, which protects your sign-in. Quit Graphbrain and open it again. ' +
        'If macOS asks, allow access to the Keychain.',
    )
  }
}

/** Whether that happened the last time the tokens were needed. */
export const keychainStore = createStore(false)

async function withKeychain<T>(work: Promise<T>): Promise<T> {
  try {
    const result = await work
    keychainStore.set(false)
    return result
  } catch (error) {
    // The text is from apps/desktop/src/tokenStore.ts.
    if (!String(error).includes('keychain-unavailable')) throw error
    keychainStore.set(true)
    throw new KeychainError()
  }
}

/** Tokens encrypted with the Keychain, in place of the browser's storage. */
export function desktopTokens(): TokenStore | undefined {
  const { desktop } = window
  return (
    desktop && {
      get: () => withKeychain(desktop.getToken()),
      set: (value) => withKeychain(desktop.setToken(value)),
      clear: desktop.clearToken,
    }
  )
}

/** The newest link that was opened, until the person decided about it. */
export const deepLinkStore = createStore<string | null>(null)

export const followDeepLinks = () =>
  window.desktop?.onDeepLink((path, decided) => {
    deepLinkStore.set(path)
    const stop = deepLinkStore.subscribe(() => {
      stop()
      if (deepLinkStore.get() === null) decided()
    })
  })
