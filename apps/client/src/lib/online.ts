import { useSyncExternalStore } from 'react'
import { useSyncState } from '../data/status'

const subscribe = (listener: () => void) => {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

/** The browser says so, or the sync service cannot be reached. */
export function useOffline(): boolean {
  const browser = useSyncExternalStore(subscribe, () => navigator.onLine === false)
  return useSyncState().kind === 'offline' || browser
}
