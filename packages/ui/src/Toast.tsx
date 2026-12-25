import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { announce } from './announce'
import { Icon } from './Icon'

const DURATION = 4200

/** A popover, so that it is drawn above an open dialog. */
const showOnTop = (el: HTMLElement | null) => el?.showPopover()

const ToastContext = createContext<((text: string) => void) | null>(null)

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
  const [shown, setShown] = useState<{ text: string; key: number } | null>(null)
  const [held, setHeld] = useState(false)

  const toast = useCallback((text: string) => {
    setShown((last) => ({ text, key: (last?.key ?? 0) + 1 }))
    setHeld(false)
    announce(text)
  }, [])

  useEffect(() => {
    if (!shown || held) return
    const timer = setTimeout(() => setShown(null), DURATION)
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
        </div>
      )}
    </ToastContext>
  )
}
