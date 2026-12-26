import { Button, Dialog } from '@graphbrain/ui'
import { useRef } from 'react'
import { useDataState, type SignOutResult } from '../data/client'
import { useChanges, type Changes } from '../lib/changes'
import { CompaniesProvider, plural } from '../lib/company'
import { DbContext } from '../lib/rows'
import { LostChanges } from './ChangeLists'

type Props = {
  /** Why signing out did not happen yet. */
  asked: SignOutResult
  busy: boolean
  onCancel: () => void
  /** `discardPending` as for `DataClient.signOut`. */
  onConfirm: (discardPending: boolean) => void
}

/** Lists what signing out would lose, and asks for a second time. */
export function SignOutDialog(props: Props) {
  const data = useDataState()
  // It is above the pages, which have these from the app.
  if (data.phase !== 'open') return <Question {...props} hidden={data.phase === 'locked'} />
  return (
    <DbContext value={data.db}>
      <CompaniesProvider userId={data.userId}>
        <WithChanges {...props} />
      </CompaniesProvider>
    </DbContext>
  )
}

const WithChanges = (props: Props) => <Question {...props} changes={useChanges()} />

function Question({ asked, busy, onCancel, onConfirm, changes, hidden }: Props & { changes?: Changes; hidden?: boolean }) {
  const cancel = useRef<HTMLButtonElement>(null)
  const { queueLost } = asked
  // Kept up to date: they can upload, or another tab can add some, while this is open.
  const now = asked.pending !== null && changes?.ready ? changes : null
  const waiting = now?.waiting ?? []
  const aside = now?.refusals.filter(({ onlyHere }) => onlyHere) ?? []
  const count = now ? waiting.length + aside.length : asked.pending
  const nothing = count === 0 && !queueLost
  return (
    <Dialog
      open
      title={nothing ? 'Sign out?' : 'Sign out and lose changes?'}
      initialFocus={cancel}
      onClose={onCancel}
      // With nothing to lose it asks again if there is something after all.
      onSubmit={() => onConfirm(!nothing)}
      footer={
        <>
          <Button ref={cancel} variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant={nothing ? 'primary' : 'danger'} busy={busy}>
            {nothing ? 'Sign out' : 'Sign out and delete'}
          </Button>
        </>
      }
    >
      {count === null && (
        <p>
          We could not check whether this device has changes that are not uploaded yet. If it has, they are lost.
        </p>
      )}
      {count !== null && count > 0 && (
        <p>
          {plural(count, 'change')} only {count === 1 ? 'exists' : 'exist'} on this device.{' '}
          {count === 1 ? 'It is' : 'They are'} lost if you sign out now.
          {hidden && ' Sign in again to see what you changed.'}
        </p>
      )}
      {now && count !== 0 && <LostChanges waiting={waiting} refusals={aside} />}
      {waiting.length > 0 && <p>To keep what is waiting to upload, cancel and sign out once the sync status says Synced.</p>}
      {queueLost && (
        <p>
          The data on this device was damaged, and some changes could not be read. What may still be saved from the
          damaged file is deleted too.
        </p>
      )}
      {nothing && <p>There are no changes left that only exist on this device.</p>}
      <p>Signing out deletes everything Graphbrain keeps on this device.</p>
    </Dialog>
  )
}
