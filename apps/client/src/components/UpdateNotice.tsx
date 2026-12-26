import { Button } from '@graphbrain/ui'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useDataState } from '../data/client'
import { useSyncState } from '../data/status'
import { inUse, reloadToUpdate, updateStore } from '../lib/update'
import { Notice } from './Notice'

/** A notice with the button that reloads into the newest version. A plain reload starts the stored one again. */
export function ReloadNotice({
  icon,
  unavailable,
  children,
}: {
  icon: 'alert' | 'download'
  unavailable?: string
  children: ReactNode
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'blocked'>('idle')
  return (
    <Notice
      icon={icon}
      action={
        <Button
          busy={state === 'busy'}
          unavailable={unavailable}
          onClick={() => {
            setState('busy')
            void reloadToUpdate().then((done) => done || setState('blocked'))
          }}
        >
          Reload to update
        </Button>
      }
    >
      {state === 'blocked'
        ? 'Another Graphbrain tab has something open that is not saved. Save or close it there, then try again.'
        : children}
    </Notice>
  )
}

/** A new version of the app waits, or another tab already uses it. */
export function UpdateNotice() {
  const update = useSyncExternalStore(updateStore.subscribe, updateStore.get)
  const data = useDataState()
  const synced = useSyncState().kind === 'synced'
  // Where the browser keeps the data only as long as the page, a reload deletes what was not uploaded.
  const wouldLose = data.phase === 'open' && data.storage === 'memory_only' && !synced

  useEffect(() => {
    if (update !== 'replaced' || wouldLose) return
    const follow = () => {
      if (!inUse()) void reloadToUpdate()
    }
    follow()
    const timer = setInterval(follow, 1000) // until what is open here is saved or left
    return () => clearInterval(timer)
  }, [update, wouldLose])

  if (update === 'none') return null
  return (
    <ReloadNotice
      icon="download"
      unavailable={wouldLose ? 'Changes are not uploaded yet, and a reload would lose them.' : undefined}
    >
      {update === 'ready'
        ? 'A new version of Graphbrain is ready. Saved changes are kept. Save what you are typing before you reload.'
        : 'Graphbrain was updated in another tab. This one follows when you have saved or closed what is open here.'}
    </ReloadNotice>
  )
}
