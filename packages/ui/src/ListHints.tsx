import type { ReactNode } from 'react'

/** The bar under a Table or Tree: its keys, and at the end a count such as "31 people". */
export function ListHints({ children }: { children?: ReactNode }) {
  return (
    <div className="ui-hints-bar">
      <div className="ui-hints">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Move
        </span>
        <span>
          <kbd>↩</kbd> Open
        </span>
        <span>
          <kbd>esc</kbd> Close
        </span>
        <span className="ui-hints-count">{children}</span>
      </div>
    </div>
  )
}
