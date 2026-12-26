import { useLayoutEffect, useRef } from 'react'
import { useSingleKeys } from './settings'

/**
 * Shortcuts of one letter for as long as the caller is on screen. Not while somebody types,
 * nor when they are turned off. Ready as soon as the page is drawn. Give each a visible control and a row in ShortcutsDialog.
 */
export function useShortcuts(shortcuts: Record<string, (() => void) | undefined>) {
  const [on] = useSingleKeys()
  const latest = useRef(shortcuts)
  useLayoutEffect(() => {
    latest.current = shortcuts
  })
  useLayoutEffect(() => {
    if (!on) return
    // Not while a dialog is open: it lets no key press through.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      if ((e.target as HTMLElement).closest?.('input, select, textarea, [contenteditable], dialog, .ui-popover')) return
      const run = latest.current[e.key]
      if (!run) return
      e.preventDefault()
      run()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [on])
}

/** With focus nowhere, an arrow key goes to the list of the page. */
export function useArrowsInto(focusList: () => void) {
  const latest = useRef(focusList)
  useLayoutEffect(() => {
    latest.current = focusList
  })
  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
      if (document.activeElement !== document.body) return
      e.preventDefault()
      latest.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])
}
