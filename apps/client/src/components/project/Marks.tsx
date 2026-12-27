import type { StatusCategory } from '@graphbrain/domain'
import { Icon, MenuItem, Popover } from '@graphbrain/ui'
import { useId, useRef, useState } from 'react'
import { COLOURS, type Colour } from '../../data/projects'
import { COLOUR_NAMES, colourOf } from '../../lib/projects'

/** The square of a project. Decoration only: write the name next to it. */
export const Swatch = ({ colour }: { colour: Colour }) => (
  <span className="swatch" style={colourOf(colour)} aria-hidden="true" />
)

/** The dot of a label. */
export const Dot = ({ colour }: { colour: Colour }) => <span className="dot" style={colourOf(colour)} aria-hidden="true" />

/** A ring, partly filled, or a tick, so that statuses differ by more than colour. `part` is from `partOf`. */
export function StatusMark({ category, colour, part = 0 }: { category: StatusCategory; colour: Colour; part?: number }) {
  const c = `var(--c-${colour})`
  if (category === 'finished') {
    return (
      <svg className="mark" viewBox="0 0 14 14" aria-hidden="true">
        <circle cx="7" cy="7" r="6.4" fill={c} />
        <path d="m4.3 7.2 1.9 1.9 3.5-3.9" fill="none" stroke="var(--raised)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  const r = 3.6
  const angle = 2 * Math.PI * part
  const [x, y] = [7 + r * Math.sin(angle), 7 - r * Math.cos(angle)].map((n) => n.toFixed(2))
  return (
    <svg className="mark" viewBox="0 0 14 14" aria-hidden="true">
      <circle cx="7" cy="7" r="5.7" fill="none" stroke={c} strokeWidth="1.4" />
      {category === 'in_progress' && part > 0 && (
        <path fill={c} d={`M7 7V${7 - r}A${r} ${r} 0 ${part > 0.5 ? 1 : 0} 1 ${x} ${y}z`} />
      )}
    </svg>
  )
}

/** One of the colours, in a form. Radio buttons, so arrow keys move through them. */
export function ColourField({ value, onChange }: { value: Colour; onChange: (colour: Colour) => void }) {
  const name = useId()
  return (
    <fieldset className="ui-field colours">
      <legend>Colour</legend>
      <div>
        {COLOURS.map((one) => (
          <label key={one} title={COLOUR_NAMES[one]} style={colourOf(one)}>
            <input type="radio" name={name} value={one} checked={one === value} aria-label={COLOUR_NAMES[one]} onChange={() => onChange(one)} />
            <Icon name="check" />
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** The mark of a status or label as a button that changes its colour at once. */
export function ColourButton({
  of,
  value,
  onChange,
  children,
}: {
  /** Whose colour: "Bug". */
  of: string
  value: Colour
  onChange: (colour: Colour) => void
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="mark-btn"
        aria-label={`Colour of ${of}: ${COLOUR_NAMES[value]}`}
        title="Change colour"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {children}
      </button>
      <Popover open={open} anchor={anchor} menu label={`Colour of ${of}`} onClose={() => setOpen(false)} className="colour-menu">
        {COLOURS.map((one) => (
          <MenuItem key={one} media={<Swatch colour={one} />} checked={one === value} onSelect={() => onChange(one)}>
            {COLOUR_NAMES[one]}
          </MenuItem>
        ))}
      </Popover>
    </>
  )
}
