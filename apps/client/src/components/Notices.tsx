import { Button, Icon, type IconName } from '@graphbrain/ui'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useDataClient, useDataState } from '../data/client'
import { useOffline } from '../lib/online'

/** What the person has to know wherever they are. Each stays until it no longer holds. */
export function Notices({ offlineNote }: { offlineNote?: string }) {
  const client = useDataClient()
  const data = useDataState()
  const offline = useOffline()
  const navigate = useNavigate()
  if (data.phase !== 'open') return null
  const { signInNeeded, updateRequired, recovery, storage } = data
  return (
    <div role="status">
      {recovery?.queueLost && (
        <Notice icon="alert" action={<Button onClick={() => void client.dismissRecovery()}>I understand</Button>}>
          The data on this device was damaged and is downloaded again.{' '}
          {recovery.queueLost === 'all'
            ? 'Changes that were not uploaded yet are lost.'
            : 'Some changes that were not uploaded yet may be lost.'}
        </Notice>
      )}
      {signInNeeded && (
        <Notice icon="alert" action={<Button onClick={() => navigate('/sign-in')}>Sign in</Button>}>
          Sign in again to sync. Your changes are kept on this device until then.
        </Notice>
      )}
      {updateRequired && (
        <Notice icon="alert" action={<Button onClick={() => location.reload()}>Reload to update</Button>}>
          This version of Graphbrain is too old to sync. Your changes are kept on this device.
        </Notice>
      )}
      {storage === 'may_be_cleared' && (
        <Notice icon="alert">
          Your browser may delete Graphbrain&apos;s data from this device when space runs low, with changes that are not
          uploaded yet. Go online regularly so that they upload.
        </Notice>
      )}
      {storage === 'memory_only' && (
        <Notice icon="alert">
          Your browser keeps Graphbrain&apos;s data only until you close it. Changes that are not uploaded by then are
          lost. A normal window, not a private one, may keep them.
        </Notice>
      )}
      {offline && !signInNeeded && (
        <Notice icon="offline">
          You&apos;re offline.{' '}
          {offlineNote ?? 'Keep working: your changes are saved on this device and upload later.'}
        </Notice>
      )}
    </div>
  )
}

function Notice({ icon, action, children }: { icon: IconName; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="note">
      <Icon name={icon} />
      <span>{children}</span>
      {action}
    </div>
  )
}
