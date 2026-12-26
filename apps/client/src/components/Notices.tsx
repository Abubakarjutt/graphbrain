import { Button } from '@graphbrain/ui'
import { useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import { useDataClient, useDataState } from '../data/client'
import type { StorageStatus } from '../data/db'
import { useChanges } from '../lib/changes'
import { KeychainError, keychainStore } from '../lib/desktop'
import { useOffline } from '../lib/online'
import { Notice } from './Notice'
import { LOST_ON_RELOAD, losesOnReload, ReloadNotice, UpdateNotice } from './UpdateNotice'

/** What the person has to know wherever they are. Each stays until it no longer holds. */
export function Notices({ offlineNote }: { offlineNote?: string }) {
  const client = useDataClient()
  const data = useDataState()
  const offline = useOffline()
  const navigate = useNavigate()
  const keychainDenied = useSyncExternalStore(keychainStore.subscribe, keychainStore.get)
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
      {keychainDenied && <Notice icon="alert">{new KeychainError().message}</Notice>}
      {updateRequired && <TooOld storage={storage} />}
      <UpdateNotice quiet={updateRequired} />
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
      {offline && !signInNeeded && !keychainDenied && (
        <Notice icon="offline">
          You&apos;re offline.{' '}
          {offlineNote ?? 'Keep working: your changes are saved on this device and upload later.'}
        </Notice>
      )}
    </div>
  )
}

function TooOld({ storage }: { storage: StorageStatus | null }) {
  const loses = losesOnReload(storage, useChanges())
  return (
    <ReloadNotice icon="alert" required loses={loses}>
      This version of Graphbrain is too old to sync.{' '}
      {loses ? LOST_ON_RELOAD : 'Your changes are kept on this device.'}
    </ReloadNotice>
  )
}
