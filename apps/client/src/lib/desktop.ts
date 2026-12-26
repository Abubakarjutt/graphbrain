import { createStore } from '../data/browser'
import type { TokenStore } from '../data/session'

/** What the preload of the Mac app adds to its pages: apps/desktop/src/preload.ts. */
export type Desktop = {
  getToken(): Promise<string | null>
  setToken(value: string): Promise<void>
  clearToken(): Promise<void>
  /** Gets a path of this app for every `graphbrain://` link, also the one that started the app. */
  onDeepLink(callback: (path: string) => void): void
}

declare global {
  interface Window {
    /** Only in the Mac app. */
    desktop?: Desktop
  }
}

/** Tokens encrypted with the Keychain, in place of the browser's storage. */
export function desktopTokens(): TokenStore | undefined {
  const { desktop } = window
  return desktop && { get: desktop.getToken, set: desktop.setToken, clear: desktop.clearToken }
}

/** The newest link that was opened, until the person decided about it. */
export const deepLinkStore = createStore<string | null>(null)

export const followDeepLinks = () => window.desktop?.onDeepLink((path) => deepLinkStore.set(path))
