import {
  createContext,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { announce } from './announce'
import { tabbable } from './focus'
import { Icon, type IconName } from './Icon'

export type PopoverProps = {
  /** The button that opens it. Give that button aria-expanded and aria-haspopup. */
  anchor: RefObject<HTMLElement | null>
  label: string
  onClose: () => void
  /** Its content is a list of MenuItem. */
  menu?: boolean
  above?: boolean
  /** Lines up with the right edge of the button. Default: the left. */
  alignEnd?: boolean
  className?: string
  /** Where focus goes when it closes by a key or a choice. Default: the button. */
  returnFocus?: () => void
  children: ReactNode
}

const CloseContext = createContext<() => void>(() => {})

/** Something small next to the button that opened it. Not modal: a press elsewhere closes it. */
export function Popover({ open, ...props }: PopoverProps & { open: boolean }) {
  return open ? <OpenPopover {...props} /> : null
}

function OpenPopover({ anchor, label, onClose, menu, above, alignEnd, className = '', returnFocus, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const latestClose = useRef(onClose)
  useLayoutEffect(() => {
    latestClose.current = onClose
  })
  const closeAndReturn = () => {
    if (returnFocus) returnFocus()
    else anchor.current?.focus()
    latestClose.current()
  }

  useLayoutEffect(() => {
    const el = ref.current!
    // What was chosen in it can take the button away.
    const at = anchor.current?.getBoundingClientRect()
    if (!at) return
    const left = alignEnd ? at.right - el.offsetWidth : at.left
    el.style.left = `${Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8))}px`
    if (above) el.style.bottom = `${innerHeight - at.top + 5}px`
    else {
      const height = el.offsetHeight
      const fits = at.bottom + 5 + height <= innerHeight - 8
      const top = fits ? at.bottom + 5 : at.top - 5 - height
      el.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`
    }
    // Each time: what is chosen in it can move the button, such as by closing a side panel.
  })
  useLayoutEffect(() => {
    const el = ref.current!
    const chosen = el.querySelector<HTMLElement>('[role=menuitemradio][aria-checked=true]')
    ;(chosen ?? tabbable(el)[0] ?? el).focus()
    // Only when it opens.
  }, [])

  useEffect(() => {
    const isElsewhere = (target: EventTarget | null) =>
      target instanceof Node && !ref.current?.contains(target) && !anchor.current?.contains(target)
    const onOther = (e: Event) => {
      if (isElsewhere(e.target)) latestClose.current()
    }
    const onResize = () => latestClose.current()
    document.addEventListener('pointerdown', onOther)
    document.addEventListener('focusin', onOther)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onOther)
      document.removeEventListener('focusin', onOther)
      window.removeEventListener('resize', onResize)
    }
  }, [anchor])

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const items = tabbable(e.currentTarget)
    const at = items.indexOf(document.activeElement as HTMLElement)
    const go = (to: number) => {
      e.preventDefault()
      e.stopPropagation()
      items.at(to % items.length)?.focus()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeAndReturn()
    } else if (e.key === 'Tab' && (menu || at === (e.shiftKey ? 0 : items.length - 1) || at < 0)) {
      // It is at the end of the page, so Tab would leave from there.
      e.preventDefault()
      closeAndReturn()
    } else if (items.length === 0) return
    else if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1)
    else if (menu && e.key === 'Home') go(0)
    else if (menu && e.key === 'End') go(-1)
    else if (menu && e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const starts = (item: HTMLElement) =>
        item.querySelector('.ui-menu-label')?.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase())
      const next = [...items.slice(at + 1), ...items.slice(0, at + 1)].find(starts)
      if (next) go(items.indexOf(next))
    }
  }

  // In the body, because a parent that is moved with a transform would move it too.
  return createPortal(
    <div
      ref={ref}
      role={menu ? 'menu' : 'dialog'}
      aria-label={label}
      tabIndex={-1}
      className={`ui-popover ${className}`}
      onKeyDown={onKeyDown}
    >
      <CloseContext value={closeAndReturn}>{children}</CloseContext>
    </div>,
    document.body,
  )
}

export type MenuItemProps = {
  children: ReactNode
  /** Called after the menu closed. */
  onSelect: () => void
  icon?: IconName
  /** In place of an icon. */
  media?: ReactNode
  detail?: ReactNode
  /** For one of several choices. */
  checked?: boolean
  /** Why it cannot be used now. */
  unavailable?: string
}

export function MenuItem({ children, onSelect, icon, media, detail, checked, unavailable }: MenuItemProps) {
  const close = use(CloseContext)
  const reasonId = useId()
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      aria-disabled={unavailable ? true : undefined}
      aria-describedby={unavailable ? reasonId : undefined}
      className="ui-menu-item"
      onClick={() => {
        if (unavailable) return announce(unavailable)
        close()
        onSelect()
      }}
    >
      {media ?? (icon && <Icon name={icon} />)}
      <span className="ui-menu-label ui-trunc">{children}</span>
      {detail && <small>{detail}</small>}
      {checked && <Icon name="check" />}
      {unavailable && (
        <span id={reasonId} hidden>
          {unavailable}
        </span>
      )}
    </button>
  )
}
