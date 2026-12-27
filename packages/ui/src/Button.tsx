import { useId, type ComponentProps, type ReactNode } from 'react'
import { announce } from './announce'
import { Icon, type IconName } from './Icon'
import { useTip } from './Tip'

type Shared = Omit<
  ComponentProps<'button'>,
  'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur' | 'aria-disabled'
> & {
  /** Shown on hover and keyboard focus. Name the shortcut here: "Filter people (F)". */
  tip?: string
  /** Why it cannot be used now. It keeps its place in the Tab order and gives this reason. */
  unavailable?: string
  /** The action is running: more presses are ignored, and focus stays here. */
  busy?: boolean
}

export type ButtonProps = Shared & {
  variant?: 'default' | 'primary' | 'danger' | 'quiet'
  icon?: IconName
  /** Marks a button whose effect is on now, such as a filter in use. */
  active?: boolean
}

export function Button({ variant = 'default', icon, active, className = '', children, ...props }: ButtonProps) {
  return (
    <ButtonBase {...props} className={`ui-btn ui-btn-${variant} ${active ? 'ui-btn-active' : ''} ${className}`}>
      {icon && <Icon name={icon} />}
      <span className="ui-btn-label">{children}</span>
    </ButtonBase>
  )
}

export type IconButtonProps = Omit<Shared, 'children'> & { icon: IconName; label: string }

export function IconButton({ icon, label, tip = label, className = '', ...props }: IconButtonProps) {
  return (
    <ButtonBase {...props} tip={tip} aria-label={label} className={`ui-icon-btn ${className}`}>
      <Icon name={icon} />
    </ButtonBase>
  )
}

/** For other controls of this package. */
export function ButtonBase({ tip, unavailable, busy, onClick, children, ...props }: Shared & { children: ReactNode }) {
  const reasonId = useId()
  const { tipId, show, hide, handlers, node } = useTip(unavailable ?? tip, unavailable ? { delay: 1 } : {})
  const describedBy = [props['aria-describedby'], unavailable ? reasonId : tipId].filter(Boolean).join(' ')
  return (
    <>
      <button
        type="button"
        {...props}
        {...handlers}
        aria-describedby={describedBy || undefined}
        aria-disabled={unavailable || busy ? true : undefined}
        aria-busy={busy || undefined}
        onClick={(e) => {
          if (unavailable || busy) {
            e.preventDefault()
            if (unavailable) {
              show(e.currentTarget)
              announce(unavailable)
            }
            return
          }
          hide()
          onClick?.(e)
        }}
      >
        {children}
      </button>
      {unavailable && (
        <span id={reasonId} hidden>
          {unavailable}
        </span>
      )}
      {node}
    </>
  )
}
