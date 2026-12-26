import { Button, Dialog } from '@graphbrain/ui'
import { useRef, useSyncExternalStore, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useDataClient } from '../data/client'
import { LinkError } from '../data/session'
import { deepLinkStore } from '../lib/desktop'
import { linkProblem } from '../routes/LinkCallback'

/**
 * Asks before it follows a `graphbrain://` link. Any web page can open one, at any moment, so
 * nothing is sent and the page stays as it is until the person agrees.
 */
export function DeepLinks() {
  const path = useSyncExternalStore(deepLinkStore.subscribe, deepLinkStore.get)
  // A newer link asks anew, with the focus on the safe button.
  return path === null ? null : <Question key={path} path={path} />
}

function Question({ path }: { path: string }) {
  const { session } = useDataClient()
  const navigate = useNavigate()
  const safe = useRef<HTMLButtonElement>(null)
  const close = () => deepLinkStore.set(null)
  const { pathname, searchParams } = new URL(path, 'http://app.invalid')

  let title: string
  let text: ReactNode
  let action: string | null = null
  if (pathname.startsWith('/invite/')) {
    title = 'Open this invitation?'
    text = 'A link wants to open an invitation to a company. What you are typing here and have not saved is lost.'
    action = 'Open invitation'
  } else {
    const email = session.awaitedLink
    const problem = linkProblem(searchParams) ?? (email === null ? new LinkError().message : null)
    title = problem ? 'This link did not work' : 'Finish signing in?'
    text = problem ?? (
      <>
        A link wants to sign you in as <b>{email}</b>. Continue only if you just opened it from your email.
      </>
    )
    if (!problem) action = 'Sign in'
  }

  function follow() {
    close()
    if (action) void navigate(path)
  }
  return (
    <Dialog
      open
      title={title}
      initialFocus={safe}
      onClose={close}
      onSubmit={follow}
      footer={
        action ? (
          <>
            <Button ref={safe} variant="quiet" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              {action}
            </Button>
          </>
        ) : (
          <Button ref={safe} type="submit">
            OK
          </Button>
        )
      }
    >
      <p>{text}</p>
    </Dialog>
  )
}
