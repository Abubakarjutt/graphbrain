import {
  Component,
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react'

export type OpenProps = {
  /** The item whose details are open. */
  openId?: string | null
  onOpen?: (id: string) => void
  /** Enter on the item that is already open: move focus into its details. */
  onEnterOpen?: () => void
  /** The keyboard moved to another item. Open details can follow it. */
  onMove?: (id: string) => void
}

/** The closest item to `id` that is still there: the one after it, or else the one before. */
function neighbour(id: string, before: string[], ids: string[]): string | null {
  const at = before.indexOf(id)
  if (at < 0) return null
  const left = new Set(ids)
  return before.slice(at).find((other) => left.has(other)) ?? before.slice(0, at).findLast((other) => left.has(other)) ?? null
}

/** Calls `run` when the page still shows what it did before this update. Hooks cannot. */
class BeforeUpdate extends Component<{ run: () => void }> {
  getSnapshotBeforeUpdate() {
    this.props.run()
    return null
  }
  componentDidUpdate() {}
  render() {
    return null
  }
}

/**
 * A list with one Tab stop, moved by the arrow keys. The items are what takes focus, anywhere
 * in the container, and carry their id in data-id. `scroller` scrolls them, and takes focus when
 * the last item goes while it has focus. Render `watcher` anywhere in the component.
 */
export function useRovingItems<E extends HTMLElement>(
  ids: string[],
  { openId = null, onOpen, onEnterOpen, onMove }: OpenProps,
  container: RefObject<E | null>,
  scroller: RefObject<HTMLElement | null>,
) {
  /** May name an item that is not here yet. */
  const [wanted, setWanted] = useState(openId)
  const [lastOpen, setLastOpen] = useState(openId)
  if (openId !== lastOpen) {
    setLastOpen(openId)
    if (openId !== null) setWanted(openId)
  }
  const [lastIds, setLastIds] = useState(ids)
  // Not for an empty list, so that a place is kept while everything loads again.
  if (ids !== lastIds && ids.length > 0) {
    setLastIds(ids)
    if (wanted !== null && !ids.includes(wanted)) setWanted(neighbour(wanted, lastIds, ids) ?? wanted)
  }
  const current = wanted !== null && ids.includes(wanted) ? wanted : (ids[0] ?? null)

  const find = (id: string) =>
    [...(container.current?.querySelectorAll<HTMLElement>('[data-id]') ?? [])].find((el) => el.dataset.id === id)
  const idOf = (el: Element) => el.closest<HTMLElement>('[data-id]')?.dataset.id ?? null

  /** Asked for, but not here yet or behind a dialog. Dropped when the person does something. */
  const request = useRef<string | null>(null)
  useEffect(() => {
    const drop = () => {
      request.current = null
    }
    document.addEventListener('keydown', drop, true)
    document.addEventListener('pointerdown', drop, true)
    return () => {
      document.removeEventListener('keydown', drop, true)
      document.removeEventListener('pointerdown', drop, true)
    }
  }, [])

  function tryRequest() {
    const el = request.current === null ? undefined : find(request.current)
    el?.focus({ preventScroll: true })
    if (!el || document.activeElement !== el) return
    request.current = null
    el.scrollIntoView({ block: 'nearest' })
  }

  function focusItem(id = current) {
    if (id === null) return scroller.current?.focus()
    request.current = id
    setWanted(id)
    tryRequest()
  }

  const openIsHere = openId !== null && ids.includes(openId)
  useLayoutEffect(() => {
    if (openIsHere) find(openId)?.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `find` only reads the page
  }, [openId, openIsHere])

  /** Just before this update. Not from focus events: React drops those that happen in an update. */
  const focused = useRef<string | null>(null)
  const wasInView = useRef(false)
  const watcher = createElement(BeforeUpdate, {
    run() {
      const active = document.activeElement
      focused.current = active && container.current?.contains(active) ? idOf(active) : null
      const item = focused.current !== null && find(focused.current)?.getBoundingClientRect()
      const view = scroller.current?.getBoundingClientRect()
      wasInView.current = Boolean(item && view && item.bottom > view.top && item.top < view.bottom)
    },
  })
  const shownIds = useRef(ids)
  useLayoutEffect(() => {
    const changed = shownIds.current !== ids
    shownIds.current = ids
    const id = focused.current
    if (id !== null && !ids.includes(id)) {
      if (document.activeElement === document.body) focusItem()
    } else if (id !== null && document.activeElement === document.body) {
      focusItem(id) // it is drawn somewhere else now, such as in another column
    } else if (id !== null && changed && wasInView.current) {
      find(id)?.scrollIntoView({ block: 'nearest' }) // it may have been sorted elsewhere
    }
    if (ids.length > 0 && document.activeElement === scroller.current) focusItem()
    tryRequest()
  })

  function moveTo(index: number) {
    const id = ids[Math.max(0, Math.min(ids.length - 1, index))]
    if (id === undefined || id === current) return
    focusItem(id)
    onMove?.(id)
  }

  /** True when the key was used. */
  function handleKey(e: KeyboardEvent<E>): boolean {
    const target = e.target as HTMLElement
    if (target.dataset.id === undefined) return false // a control inside an item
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
    watcher,
    props: {
      onFocus: (e: FocusEvent<E>) => {
        const id = idOf(e.target)
        if (id !== null) setWanted(id) // null: the empty list, or a dialog that an item renders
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
