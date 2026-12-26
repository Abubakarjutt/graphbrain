import { Button, Dialog } from '@graphbrain/ui'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useDataState } from '../data/client'
import type { StorageStatus } from '../data/db'
import { useSyncState } from '../data/status'
import type { Changes } from '../lib/changes'
import { inUse, reloadToUpdate, updateStore, type NotReloaded } from '../lib/update'
import { Notice } from './Notice'

const PROBLEMS: Record<NotReloaded, string> = {
  blocked: 'Another Graphbrain tab has something open that is not saved. Save or close it there, then try again.',
  failed: 'The new version could not be loaded. Check your connection, then try again.',
  none: 'There is no newer version yet. Try again later.',
}

/** For where `losesOnReload` is true. */
export const LOST_ON_RELOAD =
  'Changes that are not uploaded will be lost when you reload, because your browser keeps them only as long as this page.'

/** Whether a reload deletes changes. A version that is too old cannot upload them first. */
export const losesOnReload = (storage: StorageStatus | null, { ready, waiting, refusals }: Changes) =>
  storage === 'memory_only' && (!ready || waiting.length > 0 || refusals.some(({ onlyHere }) => onlyHere))

/**
 * Reloads into the newest version. A plain reload starts the stored one again. Render `question`
 * where it stays while it is open, and `problem` next to the button.
 */
export function useReload({
  required,
  onReload,
  returnFocus,
}: {
  /** This version is of no use any more. */
  required: boolean
  /** Called when it starts, so after the question. */
  onReload?: () => void
  returnFocus?: () => void
}) {
  const [state, setState] = useState<'idle' | 'busy' | NotReloaded>('idle')
  const [asking, setAsking] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const reload = () => {
    setAsking(false)
    setState('busy')
    onReload?.()
    void reloadToUpdate({ required }).then((outcome) => outcome !== 'reloading' && setState(outcome))
  }
  return {
    busy: state === 'busy',
    problem: state === 'idle' || state === 'busy' ? '' : PROBLEMS[state],
    /** `loses`: it deletes changes, so it asks first. */
    start: ({ loses }: { loses: boolean }) => (loses ? setAsking(true) : reload()),
    question: (
      <Dialog
        open={asking}
        title="Reload and lose changes?"
        initialFocus={cancel}
        returnFocus={returnFocus}
        onClose={() => setAsking(false)}
        onSubmit={reload}
        footer={
          <>
            <Button ref={cancel} variant="quiet" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger">
              Reload and lose them
            </Button>
          </>
        }
      >
        <p>
          Your browser keeps Graphbrain&apos;s data only as long as this page. Changes that are not uploaded are lost
          when it reloads, and this version can no longer upload them. Write down what you need first.
        </p>
      </Dialog>
    ),
  }
}

/** A notice with the button that reloads into the newest version. */
export function ReloadNotice({
  icon,
  unavailable,
  required = false,
  loses = false,
  children,
}: {
  icon: 'alert' | 'download'
  unavailable?: string
  /** This version is of no use any more. */
  required?: boolean
  /** The reload deletes changes, so it asks first. */
  loses?: boolean
  children: ReactNode
}) {
  const { busy, problem, start, question } = useReload({ required })
  return (
    <Notice
      icon={icon}
      action={
        <Button busy={busy} unavailable={unavailable} onClick={() => start({ loses })}>
          Reload to update
        </Button>
      }
    >
      {children}
      {problem && ` ${problem}`}
      {question}
    </Notice>
  )
}

/** A new version of the app waits, or another tab already uses it. `quiet`: another notice says so. */
export function UpdateNotice({ quiet = false }: { quiet?: boolean }) {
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

  if (update === 'none' || quiet) return null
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
