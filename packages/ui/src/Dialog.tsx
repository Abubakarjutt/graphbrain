import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { IconButton } from './Button'
import { submitWithModEnter, tabbable } from './focus'

export type DialogProps = {
  title: string
  onClose: () => void
  children?: ReactNode
  /** Buttons. Put the safe one first: it gets focus when there is no field. */
  footer?: ReactNode
  /** Makes the content a form. Enter in a field and Cmd-Enter press its submit button. */
  onSubmit?: () => void
  /** Default: the first control after the close button. */
  initialFocus?: RefObject<HTMLElement | null>
  /** Called instead of giving focus back to what opened the dialog. */
  returnFocus?: () => void
}

/** A modal dialog. Its content starts fresh each time it opens. */
export function Dialog({ open, ...props }: DialogProps & { open: boolean }) {
  return open ? <OpenDialog {...props} /> : null
}

function OpenDialog({ title, onClose, children, footer, onSubmit, initialFocus, returnFocus }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const latestReturn = useRef(returnFocus)
  useLayoutEffect(() => {
    latestReturn.current = returnFocus
  })

  useLayoutEffect(() => {
    const dialog = ref.current!
    const opener = document.activeElement
    dialog.showModal()
    const first = tabbable(dialog)
    ;(initialFocus?.current ?? first[1] ?? first[0])?.focus()
    return () => {
      dialog.close()
      // After the commit, when the page the focus goes back to is complete.
      queueMicrotask(() => {
        if (dialog.isConnected) return // StrictMode's second run
        if (latestReturn.current) latestReturn.current()
        else if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus()
      })
    }
    // Only when it opens.
  }, [])

  function onKeyDown(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
      // Handled here and not left to the browser, which closes on a second Escape whatever we say.
      e.preventDefault()
      onClose()
    } else if (e.key === 'Tab') {
      const items = tabbable(e.currentTarget)
      const [from, to] = e.shiftKey ? [items[0], items.at(-1)] : [items.at(-1), items[0]]
      if (document.activeElement === from || document.activeElement === e.currentTarget) {
        e.preventDefault()
        to?.focus()
      }
    } else submitWithModEnter(e)
  }

  function onMouseDown(e: React.MouseEvent<HTMLDialogElement>) {
    if (e.target !== e.currentTarget) return
    const box = e.currentTarget.getBoundingClientRect()
    const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom
    if (!inside) onClose()
  }

  const content = (
    <>
      <div className="ui-dialog-body">{children}</div>
      {footer && <div className="ui-dialog-foot">{footer}</div>}
    </>
  )
  return (
    <dialog
      ref={ref}
      className="ui-dialog"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onMouseDown={onMouseDown}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return // a file input's
        e.preventDefault()
        onClose()
      }}
      onClose={(e) => {
        if (e.target === e.currentTarget && !e.currentTarget.open) onClose()
      }}
    >
      <div className="ui-dialog-head">
        <h2 id={titleId}>{title}</h2>
        <IconButton icon="x" label="Close" tip="Close (Esc)" onClick={onClose} />
      </div>
      {onSubmit ? (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation() // a form around the dialog in React's tree
            onSubmit()
          }}
        >
          {content}
        </form>
      ) : (
        content
      )}
    </dialog>
  )
}
