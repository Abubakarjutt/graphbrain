import { nameSchema } from '@graphbrain/domain'
import { Button, Input } from '@graphbrain/ui'
import { useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { AuthForm, AuthPage, FormProblem } from '../components/AuthPage'
import { OnlineOnly } from '../components/OnlineOnly'
import { useDataClient } from '../data/client'
import { problemText } from '../lib/problem'
import { callbackUrl, safePath, withNext } from '../lib/paths'

const MIN_PASSWORD = 8

export function SignUp() {
  const { session } = useDataClient()
  const [params] = useSearchParams()
  const next = safePath(params.get('next'))
  const given = (useLocation().state as { email?: string } | null)?.email
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState(given ?? '')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<Partial<Record<'name' | 'email' | 'password' | 'form', string>>>({})
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  async function submit() {
    if (busy) return
    const name = nameSchema.safeParse(fullName)
    const address = email.trim()
    const wrong = {
      ...(name.success ? {} : { name: name.error.issues[0]!.message }),
      ...(/^\S+@\S+$/.test(address) ? {} : { email: 'Enter your email address.' }),
      ...(password.length >= MIN_PASSWORD ? {} : { password: `Use at least ${MIN_PASSWORD} characters.` }),
    }
    setErrors(wrong)
    if (!name.success || Object.keys(wrong).length) return
    setBusy(true)
    try {
      const person = { email: address, password, fullName: name.data }
      if ((await session.signUp(person, callbackUrl(), next)) === 'confirm_email') setSent(true)
    } catch (error) {
      setErrors({ form: problemText(error) })
    }
    setBusy(false)
  }

  if (sent) {
    return (
      <AuthPage
        title="Check your email"
        intro={
          <>
            We sent a link to <b>{email.trim()}</b>. Open it{' '}
            {window.desktop ? 'on this Mac' : 'in this browser'} to confirm your address and sign in.
          </>
        }
      >
        <Button onClick={() => setSent(false)}>Use another address</Button>
      </AuthPage>
    )
  }

  return (
    <AuthPage
      title="Create your account"
      footer={
        <p>
          Already have an account? <Link to={withNext('/sign-in', next)} state={{ email }}>Sign in</Link>
        </p>
      }
    >
      <AuthForm errors={errors} onSubmit={() => void submit()}>
        <Input
          label="Full name"
          autoComplete="name"
          autoFocus
          value={fullName}
          error={errors.name}
          onChange={(e) => setFullName(e.target.value)}
        />
        <Input
          label="Email"
          type="email"
          autoComplete="username"
          value={email}
          error={errors.email}
          help={given ? 'The invitation only works with this address.' : undefined}
          readOnly={Boolean(given) && next.startsWith('/invite/')}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Input
          label="Password"
          type="password"
          autoComplete="new-password"
          value={password}
          error={errors.password}
          help={errors.password ? undefined : `At least ${MIN_PASSWORD} characters.`}
          onChange={(e) => setPassword(e.target.value)}
        />
        <FormProblem>{errors.form}</FormProblem>
        <div className="auth-actions">
          <OnlineOnly reason="You're offline. Creating an account needs a connection.">
            <Button type="submit" variant="primary" busy={busy}>
              Create account
            </Button>
          </OnlineOnly>
        </div>
      </AuthForm>
    </AuthPage>
  )
}
