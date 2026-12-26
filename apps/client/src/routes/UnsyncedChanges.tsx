import { EmptyState } from '@graphbrain/ui'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { QueuedChanges, RefusedChanges } from '../components/ChangeLists'
import { AuthPage } from '../components/AuthPage'
import { Page } from '../components/Shell'
import { useChanges } from '../lib/changes'
import { plural } from '../lib/company'
import { useOffline } from '../lib/online'

/** `/c/:slug/unsynced`, in the shell. */
export const UnsyncedChanges = () => (
  <Page title="Unsynced changes">
    <Lists inCompany />
  </Page>
)

/** `/unsynced`: the same for somebody whose last company is gone, or not on this device yet. */
export const UnsyncedWithoutCompany = () => (
  <AuthPage title="Unsynced changes">
    <Lists />
    <div className="auth-actions unsynced-back">
      <Link className="ui-btn" to="/">
        Back
      </Link>
    </div>
  </AuthPage>
)

/** Leads there from the pages outside a company, when there is anything to see. */
export function UnsyncedLink() {
  const { waiting, refusals } = useChanges()
  const count = waiting.length + refusals.length
  if (count === 0) return null
  return (
    <p>
      <Link className="link" to="/unsynced">
        {plural(count, 'change is', 'changes are')} not synced
      </Link>
    </p>
  )
}

/** Everything this person changed that the server does not have, in all their companies. */
function Lists({ inCompany = false }: { inCompany?: boolean }) {
  const { waiting, refusals, ready } = useChanges()
  const offline = useOffline()
  const page = useRef<HTMLDivElement>(null)
  const count = useRef(0)
  useEffect(() => {
    // The button that dismissed one is gone, so focus goes to the next.
    if (refusals.length < count.current && document.activeElement === document.body) {
      const next = page.current?.querySelector<HTMLElement>('.changes-actions button')
      ;(next ?? page.current)?.focus()
    }
    count.current = refusals.length
  }, [refusals.length])
  return (
    <div ref={page} className={`unsynced ${inCompany ? 'home' : ''}`} tabIndex={-1}>
      {ready && waiting.length + refusals.length === 0 && (
        <EmptyState title="Everything is uploaded">
          Changes you make offline are listed here until they upload. So are changes that were not accepted.
        </EmptyState>
      )}
      {refusals.length > 0 && (
        <section aria-labelledby="unsynced-refused">
          <h2 id="unsynced-refused">Not accepted</h2>
          <p className="home-none">
            {inCompany
                ? 'Your company does not see these. Make the change again if it is still needed, then dismiss it here.'
                : 'Nobody else sees these. Copy what you still need, then dismiss them here.'}
          </p>
          <RefusedChanges refusals={refusals} />
        </section>
      )}
      {waiting.length > 0 && (
        <section aria-labelledby="unsynced-waiting">
          <h2 id="unsynced-waiting">Waiting to upload</h2>
          <p className="home-none">
            Saved on this device only. {offline ? "They upload when you're back online." : 'They upload as soon as they can.'}
          </p>
          <QueuedChanges waiting={waiting} />
        </section>
      )}
    </div>
  )
}
