import { Button, Dialog } from '@graphbrain/ui'
import { createContext, use, useState, type ReactNode } from 'react'
import { useDataClient, type SignOutResult } from '../data/client'
import { plural } from '../lib/company'

const SignOutContext = createContext<() => void>(() => {})

/** Signs out, after asking if that would lose changes. */
export const useSignOut = () => use(SignOutContext)

/** Above everything that signing out takes away. */
export function SignOutProvider({ children }: { children: ReactNode }) {
  const client = useDataClient()
  const [asking, setAsking] = useState<SignOutResult | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function signOut(discardPending: boolean) {
    if (busy) return
    setBusy(true)
    try {
      const result = await client.signOut({ discardPending })
      setAsking(result.done ? null : result)
    } catch (error) {
      console.error(error)
      setAsking(null)
      setProblem(
        client.state.get().phase === 'signed_out'
          ? 'You are signed out, but some data on this device could not be deleted, for example because another tab uses it. Close the other tabs and open Graphbrain again to finish.'
          : 'You are still signed in. Close other Graphbrain tabs and try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <SignOutContext value={() => void signOut(false)}>
      {children}
      <Dialog
        open={asking !== null}
        title="Sign out and lose changes?"
        onClose={() => setAsking(null)}
        footer={
          <>
            <Button variant="quiet" onClick={() => setAsking(null)}>
              Cancel
            </Button>
            <Button variant="danger" busy={busy} onClick={() => void signOut(true)}>
              Sign out and delete
            </Button>
          </>
        }
      >
        <p>{asking && whatIsLost(asking)}</p>
        <p>Signing out deletes everything Graphbrain keeps on this device.</p>
      </Dialog>
      <Dialog
        open={problem !== null}
        title="Signing out did not finish"
        onClose={() => setProblem(null)}
        footer={<Button onClick={() => setProblem(null)}>OK</Button>}
      >
        <p>{problem}</p>
      </Dialog>
    </SignOutContext>
  )
}

function whatIsLost({ pending, queueLost }: SignOutResult): string {
  if (pending === null) {
    return 'We could not check whether this device has changes that are not uploaded yet. If it has, they are lost.'
  }
  if (pending > 0) {
    const them = pending === 1 ? 'It is' : 'They are'
    return `${plural(pending, 'change')} only ${pending === 1 ? 'exists' : 'exist'} on this device. ${them} lost if you sign out now.`
  }
  if (queueLost) {
    return 'The data on this device was damaged, and some changes could not be read. What may still be saved from the damaged file is deleted too.'
  }
  return 'Changes on this device may be lost.'
}
