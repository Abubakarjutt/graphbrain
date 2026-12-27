import { useId, type ReactNode } from 'react'
import { ButtonBase } from './Button'

/** Something that is on or off and changes at once, without a Save button. */
export function Switch({
  label,
  help,
  checked,
  onChange,
  unavailable,
  busy,
}: {
  label: string
  help?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  /** Why it cannot be changed now. Show it in `help` too: the tip is only seen on the switch itself. */
  unavailable?: string
  busy?: boolean
}) {
  const id = useId()
  return (
    <div className="ui-switch-row">
      <div>
        <label htmlFor={id}>{label}</label>
        {help && (
          <p id={`${id}-help`} className="ui-help">
            {help}
          </p>
        )}
      </div>
      <ButtonBase
        id={id}
        role="switch"
        aria-checked={checked}
        aria-describedby={help ? `${id}-help` : undefined}
        className="ui-switch"
        unavailable={unavailable}
        busy={busy}
        onClick={() => onChange(!checked)}
      >
        {null}
      </ButtonBase>
    </div>
  )
}
