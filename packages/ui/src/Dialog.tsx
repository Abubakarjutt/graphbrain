import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './Button'
import { submitWithModEnter, tabbable } from './focus'

export type DialogProps = {
  title: string
  /** In place of the heading and close button. The title is then only read out. */
  header?: ReactNode
  className?: string
  onClose: () => void
  children?: ReactNode
  /** Buttons. Put the safe one first: it gets focus when there is no field. */
  footer?: ReactNode
  /** Makes the content a form. Enter in a field and Cmd-Enter press its submit button. */
  onSubmit?: () => void
  /** Default: the first control after the close button. */
  initialFocus?: RefObject<HTMLElement | null>
  /** Where focus goes when what opened the dialog is gone or cannot take it. */
  returnFocus?: () => void
}

/**
 * A modal dialog. Its content starts fresh each time it opens. While it is open no key press
 * reaches the page's own shortcuts or what it was rendered in.
 */
export function Dialog({ open, ...props }: DialogProps & { open: boolean }) {
  return open ? <OpenDialog {...props} /> : null
}

function OpenDialog({ title, header, className = '', onClose, children, footer, onSubmit, initialFocus, returnFocus }: DialogProps) {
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
        const active = document.activeElement
        if (active !== document.body && active !== opener) return // somebody chose a place already
        if (opener instanceof HTMLElement && opener !== document.body) {
          opener.focus()
          if (document.activeElement === opener) return
        }
        latestReturn.current?.()
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [])

  function onKeyDown(e: React.KeyboardEvent<HTMLDialogElement>) {
    e.stopPropagation() // React would pass it on to a panel or list that renders this dialog
    if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
      // Handled here and not left to the browser, which closes on a second Escape whatever we say.
      e.preventDefault()
      if (!e.repeat) onClose()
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
      {header ? children : <div className="ui-dialog-body">{children}</div>}
      {footer && <div className="ui-dialog-foot">{footer}</div>}
    </>
  )
  // In the body, because a form inside another form is not allowed.
  return createPortal(
    <dialog
      ref={ref}
      className={`ui-dialog ${className}`}
      aria-labelledby={header ? undefined : titleId}
      aria-label={header ? title : undefined}
      onKeyDown={onKeyDown}
      onSubmit={(e) => e.stopPropagation()} // a form around the dialog in React's tree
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
      {header ?? (
        <div className="ui-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <IconButton icon="x" label="Close" tip="Close (Esc)" onClick={onClose} />
        </div>
      )}
      {onSubmit ? (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            onSubmit()
          }}
        >
          {content}
        </form>
      ) : (
        content
      )}
    </dialog>,
    document.body,
  )
}
