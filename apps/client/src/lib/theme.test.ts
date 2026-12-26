// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { startTheme } from './theme'

function system(dark: boolean) {
  const target = new EventTarget()
  const query = Object.assign(target, { matches: dark })
  window.matchMedia = (() => query) as never
  return (next: boolean) => {
    query.matches = next
    target.dispatchEvent(new Event('change'))
  }
}
const shown = () => document.documentElement.dataset.theme
function choose(theme: string | null) {
  if (theme) localStorage.setItem('graphbrain.theme', theme)
  else localStorage.removeItem('graphbrain.theme')
  window.dispatchEvent(new StorageEvent('storage', { key: 'graphbrain.theme' })) // as from another tab
}

it('follows the system until the person chooses', () => {
  const change = system(true)
  const stop = startTheme()
  expect(shown()).toBe('dark')
  change(false)
  expect(shown()).toBe('light')
  choose('dark')
  expect(shown()).toBe('dark')
  choose('light')
  change(true)
  expect(shown()).toBe('light')
  choose(null)
  expect(shown()).toBe('dark')
  stop()
})
