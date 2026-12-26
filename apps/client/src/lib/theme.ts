import { useSyncExternalStore } from 'react'
import { createStore } from '../data/browser'
import { setting } from './settings'

export type Theme = 'light' | 'dark'

const saved = setting('graphbrain.theme')
const current = createStore<Theme>('light')

/** The person's choice, or else the system's. Call before the first render. */
export function startTheme() {
  const system = matchMedia('(prefers-color-scheme: dark)')
  const apply = () => {
    const choice = saved.get()
    const theme = choice === 'light' || choice === 'dark' ? choice : system.matches ? 'dark' : 'light'
    document.documentElement.dataset.theme = theme
    current.set(theme)
  }
  const stop = saved.subscribe(apply)
  system.addEventListener('change', apply)
  apply()
  return () => {
    stop()
    system.removeEventListener('change', apply)
  }
}

export function useTheme() {
  const theme = useSyncExternalStore(current.subscribe, current.get)
  const other: Theme = theme === 'dark' ? 'light' : 'dark'
  return { theme, other, toggle: () => saved.set(other) }
}
