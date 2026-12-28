import { Button, Dialog } from '@graphbrain/ui'
import { useState, type ReactNode } from 'react'

/** A question before something that cannot be taken back, or not by this person. */
export function Ask({
  title,
  keep,
  action,
  children,
  onAgree,
  onClose,
}: {
  title: string
  /** The safe button. */
  keep: string
  action: string
  children: ReactNode
  /** What it gives is shown as what went wrong, and the question stays. */
  onAgree: () => Promise<string | void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function agree() {
    setBusy(true)
    const wrong = await onAgree()
    setBusy(false)
    if (wrong) setProblem(wrong)
    else onClose()
  }
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      onSubmit={() => void agree()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            {keep}
          </Button>
          <Button type="submit" variant="danger" busy={busy}>
            {action}
          </Button>
        </>
      }
    >
      {children}
      {problem && (
        <p className="ui-error" role="alert">
          {problem}
        </p>
      )}
    </Dialog>
  )
}
