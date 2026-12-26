import { Button, Icon, Popover, type IconName } from '@graphbrain/ui'
import { useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useDataState } from '../data/client'
import { useSyncState, type SyncState } from '../data/status'
import { useChanges } from '../lib/changes'
import { companyPath, plural, useCompany } from '../lib/company'
import { QueuedChanges, RefusedChanges } from './ChangeLists'
import { usePendingCount } from '../lib/rows'
import { LOST_ON_RELOAD, losesOnReload, useReload } from './UpdateNotice'

export function syncLabel(state: SyncState): string {
  switch (state.kind) {
    case 'synced':
      return 'Synced'
    case 'syncing':
      return 'Syncing'
    case 'offline':
      return state.pending ? `Offline, ${state.pending} to upload` : 'Offline'
    case 'attention':
      return 'Needs attention'
  }
}

const ICONS: Record<SyncState['kind'], [IconName, string]> = {
  synced: ['synced', 'ok'],
  syncing: ['syncing', 'warn spin'],
  offline: ['offline', 'warn'],
  attention: ['alert', 'bad'],
}

/** Always visible in the sidebar. Pressing it explains the state. */
export function SyncBadge() {
  const state = useSyncState()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  // Here and not in the popover, which closes when the question opens. It opens again to say how it went.
  const reload = useReload({
    required: true,
    onReload: () => setOpen(true),
    returnFocus: () => anchor.current?.focus(),
  })
  const [icon, tone] = ICONS[state.kind]
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`side-row sync ${state.kind === 'attention' ? 'sync-attention' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name={icon} className={tone} />
        <span className="ui-trunc">{syncLabel(state)}</span>
      </button>
      <Popover
        open={open}
        anchor={anchor}
        above
        label="Sync status"
        className="sync-popover"
        onClose={() => setOpen(false)}
      >
        <SyncDetails state={state} reload={reload} onLeave={() => setOpen(false)} />
        <SeeAll onLeave={() => setOpen(false)} />
      </Popover>
      {reload.question}
    </>
  )
}

function SeeAll({ onLeave }: { onLeave: () => void }) {
  const { waiting, refusals } = useChanges()
  const company = useCompany()
  const navigate = useNavigate()
  if (waiting.length + refusals.length === 0) return null
  return (
    <Button
      onClick={() => {
        onLeave()
        void navigate(companyPath(company, '/unsynced'))
      }}
    >
      See all unsynced changes
    </Button>
  )
}

type Reload = ReturnType<typeof useReload>

function SyncDetails({ state, reload, onLeave }: { state: SyncState; reload: Reload; onLeave: () => void }) {
  const pending = usePendingCount()
  const { waiting } = useChanges()
  switch (state.kind) {
    case 'synced':
      return (
        <Details title="Everything is synced">
          This device has the latest from your company, and all your changes are uploaded.
        </Details>
      )
    case 'syncing':
      return (
        <Details title="Syncing">
          {pending ? `Uploading ${plural(pending, 'change')}.` : 'Getting the latest from your company.'} You
          can keep working.
          <QueuedChanges waiting={waiting} most={6} />
        </Details>
      )
    case 'offline':
      return (
        <Details title="You're offline">
          {state.pending
            ? `${plural(state.pending, 'change')} saved on this device. ${state.pending === 1 ? 'It uploads' : 'They upload'} when you're back online.`
            : 'Changes you make are saved on this device.'}
          <QueuedChanges waiting={waiting} most={6} />
        </Details>
      )
    case 'attention':
      return <Attention count={state.count} pending={pending} reload={reload} onLeave={onLeave} />
  }
}

function Attention({
  count,
  pending,
  reload,
  onLeave,
}: {
  count: number
  pending: number
  reload: Reload
  onLeave: () => void
}) {
  const data = useDataState()
  const changes = useChanges()
  const { refusals } = changes
  const navigate = useNavigate()
  const { signInNeeded, updateRequired } =
    data.phase === 'open' ? data : { signInNeeded: false, updateRequired: false }
  const refused = count - (signInNeeded || updateRequired ? 1 : 0)
  const kept = pending ? ` ${plural(pending, 'change')} on this device will upload then.` : ''
  const loses = data.phase === 'open' && losesOnReload(data.storage, changes)
  return (
    <>
      {signInNeeded && (
        <Details title="Sign in again" action={<Button onClick={() => navigate('/sign-in')}>Sign in</Button>}>
          Nothing syncs until you do.{kept}
        </Details>
      )}
      {updateRequired && !signInNeeded && (
        <Details
          title="Update Graphbrain"
          action={
            <Button busy={reload.busy} onClick={() => reload.start({ loses })}>
              Reload to update
            </Button>
          }
        >
          This version is too old to sync.{loses ? ` ${LOST_ON_RELOAD}` : kept}
          {reload.problem && ` ${reload.problem}`}
        </Details>
      )}
      {refused > 0 && (
        <Details title={`${plural(refused, 'change was', 'changes were')} not accepted`}>
          The server refused {refused === 1 ? 'it' : 'them'}, so your company does not see{' '}
          {refused === 1 ? 'it' : 'them'}.
          <RefusedChanges refusals={refusals} onLeave={onLeave} />
        </Details>
      )}
    </>
  )
}

function Details({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      <div className="sync-text">{children}</div>
      {action}
    </section>
  )
}
