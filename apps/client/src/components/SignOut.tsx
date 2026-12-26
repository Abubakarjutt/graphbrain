import { Button, Dialog } from '@graphbrain/ui'
import { createContext, use, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useDataClient, type SignOutResult } from '../data/client'
import { SignOutDialog } from './SignOutDialog'

const SignOutContext = createContext<() => void>(() => {})

/** Signs out, after asking if that would lose changes. */
export const useSignOut = () => use(SignOutContext)

/** Above everything that signing out takes away. */
export function SignOutProvider({ children }: { children: ReactNode }) {
  const client = useDataClient()
  const { session } = client
  const current = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.signInKey,
  )
  // The question is about one sign-in. Another tab can end it and somebody else can sign in.
  const [asking, setAsking] = useState<(SignOutResult & { signIn: string | null }) | null>(null)
  if (asking && asking.signIn !== current) setAsking(null)
  const [problem, setProblem] = useState<{ text: string; signIn: string | null } | null>(null)
  if (problem && problem.signIn !== current) setProblem(null)
  const [busy, setBusy] = useState(false)

  async function signOut(discardPending: boolean, signIn: string | null) {
    if (busy) return
    setBusy(true)
    try {
      const result = await client.signOut({ discardPending, signIn })
      setAsking(result.done ? null : { ...result, signIn })
    } catch (error) {
      console.error(error)
      setAsking(null)
      setProblem({
        signIn: session.signInKey,
        text:
          client.state.get().phase === 'signed_out'
            ? 'You are signed out, but some data on this device could not be deleted, for example because another tab uses it. Close the other tabs and open Graphbrain again to finish.'
            : 'You are still signed in. Close other Graphbrain tabs and try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SignOutContext value={() => void signOut(false, session.signInKey)}>
      {children}
      {asking && (
        <SignOutDialog
          asked={asking}
          busy={busy}
          onCancel={() => setAsking(null)}
          onConfirm={(discardPending) => void signOut(discardPending, asking.signIn)}
        />
      )}
      <Dialog
        open={problem !== null}
        title="Signing out did not finish"
        onClose={() => setProblem(null)}
        onSubmit={() => setProblem(null)}
        footer={<Button type="submit">OK</Button>}
      >
        <p>{problem?.text}</p>
      </Dialog>
    </SignOutContext>
  )
}
