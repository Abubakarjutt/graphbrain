import { Icon } from './Icon'

/** The initials of a person, or their photo. Decoration only: write the name next to it. */
export function Avatar({
  name,
  photo,
  large,
  invited,
}: {
  name: string
  /** An address that works now. */
  photo?: string
  large?: boolean
  invited?: boolean
}) {
  const size = large ? 'ui-avatar-large' : ''
  if (invited) {
    return (
      <span className={`ui-avatar ui-avatar-invited ${size}`} aria-hidden="true">
        <Icon name="mail" />
      </span>
    )
  }
  const words = name.split(/[\s-]+/).filter(Boolean)
  const initials = words.slice(0, 2).map((word) => [...word][0]!.toUpperCase())
  const colour = 1 + ((name.length * 7 + (name.charCodeAt(1) || 0)) % 4)
  return (
    <span className={`ui-avatar ui-avatar-${colour} ${size}`} aria-hidden="true">
      {photo ? <img src={photo} alt="" /> : initials.join('')}
    </span>
  )
}
