import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import { announce } from './announce'
import { IconButton } from './Button'
import { submitWithModEnter } from './focus'

export type SidePanelHandle = { focusHeading: () => void }

export type SidePanelProps = {
  ref?: Ref<SidePanelHandle>
  /** What the panel is, for screen readers: "Person details". */
  label: string
  /** Who or what it shows. */
  title: string
  subtitle?: ReactNode
  /** In place of title and subtitle. Mark with data-heading what `focusHeading` goes to. */
  heading?: ReactNode
  className?: string
  /** More buttons, before the one that closes. */
  actions?: ReactNode
  /** Beside the title: an avatar. */
  media?: ReactNode
  onClose: () => void
  /** What Escape does when it is not closing, such as cancelling an edit. */
  onEscape?: () => void
  /** Adds the previous (-1) and next (1) buttons. */
  onStep?: (by: 1 | -1) => void
  stepLabels?: [previous: string, next: string]
  /** "3 of 31". */
  position?: string
  children?: ReactNode
  footer?: ReactNode
  /** Makes the content a form. Enter in a field and Cmd-Enter press its submit button. */
  onSubmit?: () => void
  /** Where focus goes when the panel closes with focus inside. Default: what opened it. */
  returnFocus?: () => void
}

/**
 * Details beside a list. Not modal: focus stays in the list, so its arrow keys keep working,
 * until focusHeading() or Tab moves it here.
 */
export function SidePanel({
  ref,
  label,
  title,
  subtitle,
  heading: ownHeading,
  className = '',
  actions,
  media,
  onClose,
  onEscape,
  onStep,
  stepLabels = ['Previous', 'Next'],
  position,
  children,
  footer,
  onSubmit,
  returnFocus,
}: SidePanelProps) {
  const panel = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusHeading = () => (heading.current ?? panel.current?.querySelector<HTMLElement>('[data-heading]'))?.focus()
  useImperativeHandle(ref, () => ({ focusHeading }), [])

  const latest = useRef({ returnFocus, escape: onEscape ?? onClose })
  useLayoutEffect(() => {
    latest.current = { returnFocus, escape: onEscape ?? onClose }
  })

  const announced = useRef(false)
  useEffect(() => {
    // After the first time, a list item that has focus is read already.
    if (announced.current && document.activeElement?.closest('[role=grid], [role=tree]')) return
    announced.current = true
    announce(`${title}. Details open.`)
  }, [title])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || e.isComposing) return
      if (document.querySelector('dialog[open]')) return
      latest.current.escape()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useLayoutEffect(() => {
    const el = panel.current!
    const opener = document.activeElement
    return () => {
      // After the commit: focus that was in here, or in a dialog that closed with it, is then nowhere.
      queueMicrotask(() => {
        if (el.isConnected) return // StrictMode's second run
        if (document.activeElement !== document.body) return
        if (latest.current.returnFocus) latest.current.returnFocus()
        else if (opener instanceof HTMLElement) opener.focus()
      })
    }
  }, [])

  const content = (
    <>
      <div className="ui-panel-body">
        {ownHeading ?? (
          <div className="ui-panel-id">
            {media}
            <div>
              <h2 ref={heading} tabIndex={-1}>
                {title}
              </h2>
              {subtitle && <p>{subtitle}</p>}
            </div>
          </div>
        )}
        {children}
      </div>
      {footer && <div className="ui-panel-foot">{footer}</div>}
    </>
  )
  return (
    <aside ref={panel} className={`ui-panel ${className}`} aria-label={label} onKeyDown={submitWithModEnter}>
      <div className="ui-panel-head">
        {onStep && (
          <>
            <IconButton icon="up" label={stepLabels[0]} tip="Previous (↑)" onClick={() => onStep(-1)} />
            <IconButton icon="down" label={stepLabels[1]} tip="Next (↓)" onClick={() => onStep(1)} />
          </>
        )}
        <span className="ui-panel-position">{position}</span>
        {actions}
        <IconButton icon="x" label="Close panel" tip="Close (Esc)" onClick={onClose} />
      </div>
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
    </aside>
  )
}
