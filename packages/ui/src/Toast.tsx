import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { announce } from './announce'
import { Icon } from './Icon'

const DURATION = 4200
/** Time to read it, reach the button and decide. */
const DURATION_WITH_ACTION = 12_000

/** Such as Undo. Never the only way to do something: the toast goes away by itself. */
export type ToastAction = { label: string; run: () => void }

/** A popover, so that it is drawn above an open dialog. */
const showOnTop = (el: HTMLElement | null) => el?.showPopover()

const ToastContext = createContext<((text: string, action?: ToastAction) => void) | null>(null)

/**
 * Shows a short confirmation at the bottom of the window. It goes away by itself, so never use
 * it for something the person must act on or read later. It is seen and read above an open
 * dialog, but cannot be hovered there.
 */
export function useToast() {
  const toast = useContext(ToastContext)
  if (!toast) throw new Error('useToast needs a ToastProvider above it')
  return toast
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<{ text: string; action?: ToastAction; key: number } | null>(null)
  const [held, setHeld] = useState(false)
  const cameFrom = useRef<EventTarget | null>(null)

  const toast = useCallback((text: string, action?: ToastAction) => {
    setShown((last) => ({ text, action, key: (last?.key ?? 0) + 1 }))
    setHeld(false)
    announce(action ? `${text}. ${action.label} is available.` : text)
  }, [])

  useEffect(() => {
    if (!shown || held) return
    const timer = setTimeout(() => setShown(null), shown.action ? DURATION_WITH_ACTION : DURATION)
    return () => clearTimeout(timer)
  }, [shown, held])

  return (
    <ToastContext value={toast}>
      {children}
      {shown && (
        <div
          key={shown.key}
          ref={showOnTop}
          popover="manual"
          className="ui-toast"
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
        >
          <Icon name="check" />
          <span>{shown.text}</span>
          {shown.action && (
            <button
              type="button"
              onFocus={(e) => {
                cameFrom.current = e.relatedTarget
                setHeld(true)
              }}
              onBlur={() => setHeld(false)}
              onClick={() => {
                const { action } = shown
                setShown(null)
                // This button goes away.
                if (cameFrom.current instanceof HTMLElement) cameFrom.current.focus()
                action?.run()
              }}
            >
              {shown.action.label}
            </button>
          )}
        </div>
      )}
    </ToastContext>
  )
}
