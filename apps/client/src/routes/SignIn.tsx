import { Button, Input } from '@graphbrain/ui'
import { useState, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { AuthPage, FormProblem } from '../components/AuthPage'
import { OnlineOnly } from '../components/OnlineOnly'
import { useSignOut } from '../components/SignOut'
import { useDataClient } from '../data/client'
import { problemText } from '../lib/problem'
import { callbackUrl, safePath, withNext } from '../lib/paths'

/**
 * Why somebody who already has data on this device has to sign in:
 * - `locked`: 14 days without contact, so the data is hidden.
 * - `ended`: the server ended the session. The data can still be used.
 * - `unreadable`: whose data it is cannot be read.
 */
export type SignInReason = 'locked' | 'ended' | 'unreadable'

const REASONS: Record<SignInReason, { title: string; intro: ReactNode }> = {
  locked: {
    title: 'Sign in to continue',
    intro:
      'This device has not been in contact with Graphbrain for more than 14 days, so your data is hidden. It is still here, with any changes that are not uploaded yet.',
  },
  ended: {
    title: 'Sign in again',
    intro: 'Your session has ended. Changes on this device are kept and upload after you sign in.',
  },
  unreadable: {
    title: 'Sign in again',
    intro:
      'The saved sign-in on this device cannot be read. Signing in with the account you used here may bring your data back. If it does not, you can remove the data and start again.',
  },
}

/** The page shows what comes next by itself, as soon as the session changes. */
export function SignIn({ reason, email: known }: { reason?: SignInReason; email?: string }) {
  const { session } = useDataClient()
  const [params] = useSearchParams()
  const here = useLocation()
  const signOut = useSignOut()
  const [email, setEmail] = useState(known ?? (here.state as { email?: string } | null)?.email ?? '')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string; form?: string }>({})
  const [busy, setBusy] = useState<'password' | 'link' | null>(null)
  const [sent, setSent] = useState(false)

  const next = here.pathname === '/sign-in' ? safePath(params.get('next')) : here.pathname + here.search

  async function submit(how: 'password' | 'link') {
    if (busy) return
    const address = email.trim()
    const wrong = {
      ...(/^\S+@\S+$/.test(address) ? {} : { email: 'Enter your email address.' }),
      ...(how === 'link' || password ? {} : { password: 'Enter your password.' }),
    }
    setErrors(wrong)
    if (Object.keys(wrong).length) return
    setBusy(how)
    try {
      if (how === 'password') await session.signIn(address, password)
      else {
        await session.sendLink(address, callbackUrl(), next)
        setSent(true)
      }
    } catch (error) {
      setErrors({ form: problemText(error) })
    }
    setBusy(null)
  }

  if (sent) {
    return (
      <AuthPage
        title="Check your email"
        intro={
          <>
            If <b>{email.trim()}</b> has an account, a link to sign in is on its way. Open it in this browser.
            It works once.
          </>
        }
      >
        <Button onClick={() => setSent(false)}>Back to sign in</Button>
      </AuthPage>
    )
  }

  const { title, intro } = reason ? REASONS[reason] : { title: 'Sign in to Graphbrain', intro: null }
  return (
    <AuthPage
      title={title}
      intro={intro}
      footer={
        reason ? (
          <p>
            {reason === 'unreadable' ? 'Nothing helps?' : 'Not you?'}{' '}
            <button type="button" className="link" onClick={signOut}>
              {reason === 'unreadable' ? 'Remove the data on this device' : 'Sign out on this device'}
            </button>
          </p>
        ) : (
          <p>
            New here? <Link to={withNext('/sign-up', next)} state={{ email }}>Create an account</Link>
          </p>
        )
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit('password')
        }}
      >
        <Input
          label="Email"
          type="email"
          autoComplete="username"
          autoFocus={!email}
          readOnly={Boolean(known)}
          value={email}
          error={errors.email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          label="Password"
          type="password"
          autoComplete="current-password"
          autoFocus={Boolean(email)}
          value={password}
          error={errors.password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <FormProblem>{errors.form}</FormProblem>
        <div className="auth-actions">
          <OnlineOnly reason="You're offline. Signing in needs a connection.">
            <Button type="submit" variant="primary" busy={busy === 'password'}>
              Sign in
            </Button>
          </OnlineOnly>
          <OnlineOnly reason="You're offline. Sending a link needs a connection.">
            <Button busy={busy === 'link'} icon="mail" onClick={() => void submit('link')}>
              Email me a link instead
            </Button>
          </OnlineOnly>
        </div>
      </form>
    </AuthPage>
  )
}
