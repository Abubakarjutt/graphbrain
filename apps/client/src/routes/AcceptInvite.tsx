import type { Role } from '@graphbrain/domain'
import { Button } from '@graphbrain/ui'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { AuthPage, FormProblem, Splash } from '../components/AuthPage'
import { OnlineOnly } from '../components/OnlineOnly'
import { SignInLink, useSignInNeeded } from '../components/SignInLink'
import { useSignOut } from '../components/SignOut'
import { ApiError } from '../data/api'
import { useDataClient, useDataState } from '../data/client'
import { ROLE_NAMES } from '../lib/company'
import { useOffline } from '../lib/online'
import { problemText } from '../lib/problem'
import { withNext } from '../lib/paths'

type Invitation = {
  orgName: string
  email: string
  role: Role
  state: 'pending' | 'expired' | 'revoked' | 'accepted'
}

/** Ways an invitation cannot be used, by the server's error codes. */
const REFUSALS: Record<string, { title: string; text: string }> = {
  invalid_invite: {
    title: 'This invitation link is not valid',
    text: 'Check that you opened the whole link from the email, or ask for a new invitation.',
  },
  expired: {
    title: 'This invitation has expired',
    text: 'Invitations work for 7 days. Ask the person who invited you for a new one.',
  },
  revoked: {
    title: 'This invitation was withdrawn',
    text: 'Ask the person who invited you if you should still join.',
  },
  already_accepted: {
    title: 'This invitation was already used',
    text: 'If that was you, sign in and you will find the company there.',
  },
}
const REFUSED_STATES = { expired: 'expired', revoked: 'revoked', accepted: 'already_accepted' } as const

const aRole = (role: Role) => `${/^[AH]/.test(ROLE_NAMES[role]) ? 'an' : 'a'} ${ROLE_NAMES[role]}`

/** `/invite/:token`: the link in an invitation. */
export function AcceptInvite() {
  const { api, session } = useDataClient()
  const signedIn = useDataState().phase === 'open'
  const { token = '' } = useParams()
  const path = `/invite/${encodeURIComponent(token)}`
  const navigate = useNavigate()
  const signOut = useSignOut()
  const signInNeeded = useSignInNeeded()
  const offline = useOffline()
  const [invitation, setInvitation] = useState<Invitation | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const fail = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.code in REFUSALS) setRefusal(error.code)
    else setProblem(problemText(error))
  }, [])

  const load = useCallback(async () => {
    setProblem(null)
    try {
      const found = await api.requestPublic<Invitation>(`/invitations/${encodeURIComponent(token)}`)
      setInvitation(found)
      if (found.state !== 'pending') setRefusal(REFUSED_STATES[found.state])
    } catch (error) {
      fail(error)
    }
  }, [api, token, fail])
  useEffect(() => {
    if (!offline) void load()
  }, [load, offline])

  async function accept() {
    if (busy) return
    setBusy(true)
    setProblem(null)
    try {
      const { orgId } = await api.request<{ orgId: string }>(
        'POST',
        `/invitations/${encodeURIComponent(token)}/accept`,
      )
      void navigate(`/opening/${orgId}`, { replace: true })
    } catch (error) {
      fail(error)
    }
    setBusy(false)
  }

  if (refusal) {
    const { title, text } = REFUSALS[refusal]!
    return (
      <AuthPage title={title} intro={text}>
        <Link className="ui-btn" to="/">
          {signedIn ? 'Open Graphbrain' : 'Go to sign in'}
        </Link>
      </AuthPage>
    )
  }
  if (!invitation) {
    if (offline) {
      return (
        <AuthPage
          title="You're offline"
          intro="Opening an invitation needs a connection. It opens here when you are back online."
        />
      )
    }
    if (!problem) return <Splash>Opening the invitation…</Splash>
    return (
      <AuthPage title="The invitation did not open" intro={problem}>
        <Button onClick={() => void load()}>Try again</Button>
      </AuthPage>
    )
  }

  const { orgName, email, role } = invitation
  const mine = session.account?.email ?? ''
  const title = `Join ${orgName}`
  const intro: ReactNode = (
    <>
      You are invited to join as {aRole(role)}. The invitation is for <b>{email}</b>.
    </>
  )
  if (!signedIn) {
    return (
      <AuthPage title={title} intro={intro}>
        <div className="auth-actions">
          <Link className="ui-btn ui-btn-primary" to={withNext('/sign-up', path)} state={{ email }}>
            Create an account
          </Link>
          <Link className="ui-btn" to={withNext('/sign-in', path)} state={{ email }}>
            I have an account
          </Link>
        </div>
      </AuthPage>
    )
  }
  if (mine.toLowerCase() !== email.toLowerCase()) {
    return (
      <AuthPage
        title="This invitation is for someone else"
        intro={
          <>
            It was sent to <b>{email}</b>, and you are signed in as <b>{mine}</b>. To use it, sign out and
            sign in with the invited address.
          </>
        }
      >
        <div className="auth-actions">
          <Button onClick={signOut}>Sign out</Button>
          <Link className="ui-btn ui-btn-quiet" to="/">
            Back to Graphbrain
          </Link>
        </div>
      </AuthPage>
    )
  }
  if (signInNeeded) {
    return (
      <AuthPage title={title} intro={<>{intro} Your session has ended, so sign in again to join.</>}>
        <div className="auth-actions">
          <SignInLink />
          <Link className="ui-btn ui-btn-quiet" to="/">
            Not now
          </Link>
        </div>
      </AuthPage>
    )
  }
  return (
    <AuthPage title={title} intro={intro}>
      <FormProblem>{problem}</FormProblem>
      <div className="auth-actions">
        <OnlineOnly reason="You're offline. Joining a company needs a connection.">
          <Button variant="primary" busy={busy} onClick={() => void accept()}>
            Join {orgName}
          </Button>
        </OnlineOnly>
        <Link className="ui-btn ui-btn-quiet" to="/">
          Not now
        </Link>
      </div>
    </AuthPage>
  )
}
