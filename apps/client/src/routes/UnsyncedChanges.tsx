import { EmptyState } from '@graphbrain/ui'
import { useEffect, useRef } from 'react'
import { QueuedChanges, RefusedChanges } from '../components/ChangeLists'
import { Page } from '../components/Shell'
import { useChanges } from '../lib/changes'
import { useOffline } from '../lib/online'

/** Everything this person changed that the company does not have, in all their companies. */
export function UnsyncedChanges() {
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
    <Page title="Unsynced changes">
      <div ref={page} className="home unsynced" tabIndex={-1}>
        {ready && waiting.length + refusals.length === 0 && (
          <EmptyState title="Everything is uploaded">
            Changes you make offline are listed here until they upload. So are changes that were not accepted.
          </EmptyState>
        )}
        {refusals.length > 0 && (
          <section aria-labelledby="unsynced-refused">
            <h2 id="unsynced-refused">Not accepted</h2>
            <p className="home-none">
              Your company does not see these. Make the change again if it is still needed, then dismiss it here.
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
    </Page>
  )
}
