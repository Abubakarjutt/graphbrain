import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'

export type OpenProps = {
  /** The item whose details are open. */
  openId?: string | null
  onOpen?: (id: string) => void
  /** Enter on the item that is already open: move focus into its details. */
  onEnterOpen?: () => void
  /** The keyboard moved to another item. Open details can follow it. */
  onMove?: (id: string) => void
}

/**
 * A list with one Tab stop, moved by the arrow keys. The items are the container's direct
 * children and carry their id in data-id.
 */
export function useRovingItems<E extends HTMLElement>(
  ids: string[],
  { openId = null, onOpen, onEnterOpen, onMove }: OpenProps,
) {
  const container = useRef<E>(null)
  const [wanted, setWanted] = useState(openId)
  const [lastOpen, setLastOpen] = useState(openId)
  if (openId !== lastOpen) {
    setLastOpen(openId)
    if (openId !== null) setWanted(openId)
  }
  const current = wanted !== null && ids.includes(wanted) ? wanted : (ids[0] ?? null)

  const find = (id: string) =>
    ([...(container.current?.children ?? [])] as HTMLElement[]).find((el) => el.dataset.id === id)
  const idOf = (el: Element) => el.closest<HTMLElement>('[data-id]')?.dataset.id ?? null

  function focusItem(id = current) {
    const el = id === null ? undefined : find(id)
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }

  useLayoutEffect(() => {
    if (openId !== null) find(openId)?.scrollIntoView({ block: 'nearest' })
  }, [openId])

  // React sends no blur for a removed element, so `focused` still names it afterwards.
  const focused = useRef<string | null>(null)
  const previousIds = useRef(ids)
  useLayoutEffect(() => {
    const before = previousIds.current
    previousIds.current = ids
    if (focused.current === null || ids.includes(focused.current)) return
    const index = before.indexOf(focused.current)
    focused.current = null
    if (document.activeElement === document.body) focusItem(ids[Math.min(index, ids.length - 1)] ?? null)
  }, [ids])

  function moveTo(index: number) {
    const id = ids[Math.max(0, Math.min(ids.length - 1, index))]
    if (id === undefined || id === current) return
    focusItem(id)
    onMove?.(id)
  }

  /** True when the key was used. */
  function handleKey(e: KeyboardEvent<E>): boolean {
    const target = e.target as HTMLElement
    if (target.parentElement !== container.current) return false // a control inside an item
    if (e.metaKey || e.ctrlKey || e.altKey || current === null) return false
    const at = ids.indexOf(current)
    if (e.key === 'ArrowDown') moveTo(at + 1)
    else if (e.key === 'ArrowUp') moveTo(at - 1)
    else if (e.key === 'Home') moveTo(0)
    else if (e.key === 'End') moveTo(ids.length - 1)
    else if (e.key === 'Enter' && onOpen) {
      if (e.repeat) return true
      if (current === openId && onEnterOpen) onEnterOpen()
      else onOpen(current)
    } else return false
    return true
  }

  return {
    current,
    focusItem,
    moveTo,
    handleKey,
    props: {
      ref: container,
      onFocus: (e: FocusEvent<E>) => {
        focused.current = idOf(e.target)
        setWanted(focused.current)
      },
      onBlur: () => {
        focused.current = null
      },
      onClick: (e: MouseEvent<E>) => {
        const target = e.target as Element
        if (e.defaultPrevented || target.closest('a, button, input, select, textarea, label')) return
        const id = idOf(target)
        if (id !== null) onOpen?.(id)
      },
    },
  }
}
