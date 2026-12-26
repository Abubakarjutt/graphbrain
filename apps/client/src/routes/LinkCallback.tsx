import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { AuthPage, Splash } from '../components/AuthPage'
import { useDataClient } from '../data/client'
import type { Session } from '../data/session'
import { problemText } from '../lib/problem'
import { safePath } from '../lib/paths'

/** A code works once, and this page is drawn again as soon as it did. */
const finishing = new Map<string, Promise<string>>()
function finishOnce(session: Session, code: string) {
  const known = finishing.get(code) ?? session.finishLink(code)
  finishing.set(code, known)
  return known
}

/** What is wrong with a link that brought no code. Never its own text, which could be anybody's. */
export function linkProblem(params: URLSearchParams): string | null {
  if (params.get('code')) return null
  return params.get('error_code') === 'otp_expired'
    ? 'This link has expired or was already used. Ask for a new one.'
    : 'This link is not complete. Ask for a new one.'
}

/** `/auth/callback`: where the links in emails about signing in come back to. */
export function LinkCallback() {
  const { session } = useDataClient()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const code = params.get('code')
  const [problem, setProblem] = useState(() => linkProblem(params))
  useEffect(() => {
    if (!code) return
    let gone = false
    finishOnce(session, code).then(
      (next) => {
        if (!gone) void navigate(safePath(next), { replace: true })
      },
      (error: unknown) => {
        finishing.delete(code)
        if (!gone) setProblem(problemText(error))
      },
    )
    return () => {
      gone = true
    }
  }, [code, session, navigate])

  if (!problem) return <Splash busy>Signing you in…</Splash>
  return (
    <AuthPage title="This link did not work" intro={problem}>
      <Link className="ui-btn ui-btn-primary" to="/sign-in" replace>
        Go to sign in
      </Link>
    </AuthPage>
  )
}
