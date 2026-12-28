import { useSyncExternalStore } from 'react'
import { createStore } from '../data/browser'

/**
 * A choice for this browser, not for the account, so it stays after signing out. Never
 * keep anything about a person or a company here. Follows the other tabs.
 */
export function setting(key: string) {
  const read = () => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null // storage is blocked
    }
  }
  const store = createStore(read())
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key === key || event.key === null) store.set(read())
    })
  }
  return {
    ...store,
    set(value: string | null) {
      try {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
      } catch {
        // It still counts until the page closes.
      }
      store.set(value)
    },
  }
}

export const useSetting = ({ subscribe, get }: ReturnType<typeof setting>) =>
  useSyncExternalStore(subscribe, get)

const singleKeys = setting('graphbrain.single-keys')
/** Shortcuts of one letter, which can get in the way of speech input (WCAG 2.1.4). */
export const useSingleKeys = () =>
  [useSetting(singleKeys) !== 'off', (on: boolean) => singleKeys.set(on ? null : 'off')] as const

/** The company opened last, by id. Cleared at sign-out. */
export const lastCompany = setting('graphbrain.last-company')

/** 'list', or null for the board. */
export const taskView = setting('graphbrain.task-view')
