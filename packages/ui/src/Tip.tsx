import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

const HOVER_DELAY = 450
/** Long enough to move the pointer from the control onto the tip. */
const LEAVE_DELAY = 150

/** A tip for one control: put `handlers` on the control and `node` next to it. */
export function useTip(text: string | undefined, { delay = HOVER_DELAY } = {}) {
  const id = useId()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const change = (to: HTMLElement | null, ms = 0) => {
    clearTimeout(timer.current)
    if (ms) timer.current = setTimeout(() => setAnchor(to), ms)
    else setAnchor(to)
  }
  const shown = Boolean(text && anchor)
  return {
    tipId: shown ? id : undefined,
    show: (el: HTMLElement) => change(el),
    hide: () => change(null),
    handlers: {
      onPointerEnter: (e: React.PointerEvent<HTMLElement>) => change(e.currentTarget, delay),
      onPointerLeave: () => change(null, LEAVE_DELAY),
      onFocus: (e: React.FocusEvent<HTMLElement>) => {
        if (e.currentTarget.matches(':focus-visible')) change(e.currentTarget)
      },
      onBlur: () => change(null),
    },
    node: shown && (
      <Tip
        id={id}
        text={text!}
        anchor={anchor!}
        onStay={() => clearTimeout(timer.current)}
        onHide={(ms) => change(null, ms)}
      />
    ),
  }
}

type TipProps = {
  id: string
  text: string
  anchor: HTMLElement
  onStay: () => void
  onHide: (ms?: number) => void
}

function Tip({ id, text, anchor, onStay, onHide }: TipProps) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tip = ref.current!
    // A popover, so that it is drawn above an open dialog.
    tip.showPopover()
    const at = anchor.getBoundingClientRect()
    const { offsetWidth: w, offsetHeight: h } = tip
    const left = Math.min(at.left + at.width / 2 - w / 2, innerWidth - w - 6)
    tip.style.left = `${Math.max(6, left)}px`
    tip.style.top = `${at.bottom + h + 10 > innerHeight ? at.top - h - 6 : at.bottom + 6}px`
  }, [anchor, text])
  useEffect(() => {
    // Before anything else sees it: this Escape closes the tip and not the dialog or panel below.
    const hideOnEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onHide()
    }
    document.addEventListener('keydown', hideOnEscape, true)
    return () => document.removeEventListener('keydown', hideOnEscape, true)
  })
  return (
    <div
      ref={ref}
      id={id}
      role="tooltip"
      popover="manual"
      className="ui-tip"
      onPointerEnter={onStay}
      onPointerLeave={() => onHide(LEAVE_DELAY)}
    >
      {text}
    </div>
  )
}
