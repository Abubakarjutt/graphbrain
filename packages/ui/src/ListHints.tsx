import type { ReactNode } from 'react'

const LIST: [keys: string, what: string][] = [
  ['↑ ↓', 'Move'],
  ['↩', 'Open'],
  ['esc', 'Close'],
]

/** The bar under a list: its keys, and at the end a count such as "31 people". A narrow one has room for two hints. */
export function ListHints({ hints = LIST, children }: { hints?: [keys: string, what: string][]; children?: ReactNode }) {
  return (
    <div className="ui-hints-bar">
      <div className="ui-hints">
        {hints.map(([keys, what]) => (
          <span key={what}>
            {keys.split(' ').map((key) => (
              <kbd key={key}>{key}</kbd>
            ))}{' '}
            {what}
          </span>
        ))}
        <span className="ui-hints-count">{children}</span>
      </div>
    </div>
  )
}
