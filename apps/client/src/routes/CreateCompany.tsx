import { nameSchema } from '@graphbrain/domain'
import { Button, Input, Select } from '@graphbrain/ui'
import { useMemo, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router'
import { AuthForm, AuthPage, FormProblem, Splash } from '../components/AuthPage'
import { OnlineOnly } from '../components/OnlineOnly'
import { SignInLink, useSignInNeeded } from '../components/SignInLink'
import { useSignOut } from '../components/SignOut'
import { ApiError } from '../data/api'
import { useDataClient } from '../data/client'
import { useCompanies } from '../lib/company'
import { problemText } from '../lib/problem'

const MAX_SLUG = 60
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export const slugOf = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[\p{M}'’]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, '')

/** This device's zone, unless it has none that the server knows by name. */
function deviceTimezone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return zone?.includes('/') && !zone.startsWith('Etc/') ? zone : 'UTC'
}

const timezones = () => [
  ...new Set(['UTC', deviceTimezone(), ...Intl.supportedValuesOf('timeZone')]),
].sort()

function currencies() {
  const names = new Intl.DisplayNames('en', { type: 'currency' })
  return Intl.supportedValuesOf('currency')
    .map((code) => ({ code, name: names.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

type Errors = Partial<Record<'name' | 'slug' | 'currency' | 'form', string>>

export function CreateCompany() {
  const { api, session } = useDataClient()
  const navigate = useNavigate()
  const signOut = useSignOut()
  const signInNeeded = useSignInNeeded()
  const companies = useCompanies()
  // The same for every try, so that a lost answer cannot make two companies.
  const [id] = useState(() => crypto.randomUUID())
  const [name, setName] = useState('')
  const [ownSlug, setOwnSlug] = useState<string | null>(null)
  const [timezone, setTimezone] = useState(deviceTimezone)
  const [currency, setCurrency] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [busy, setBusy] = useState(false)
  const zones = useMemo(timezones, [])
  const money = useMemo(currencies, [])
  const slug = ownSlug ?? slugOf(name)

  async function submit() {
    if (busy || signInNeeded) return
    const checked = nameSchema.safeParse(name)
    const wrong: Errors = {
      ...(checked.success ? {} : { name: checked.error.issues[0]!.message }),
      ...(slug.length <= MAX_SLUG && SLUG.test(slug)
        ? {}
        : { slug: 'Use lowercase letters, numbers and single hyphens, 60 at most.' }),
      ...(currency ? {} : { currency: 'Choose a currency.' }),
    }
    setErrors(wrong)
    if (!checked.success || Object.keys(wrong).length) return
    setBusy(true)
    try {
      await api.request('POST', '/orgs', { id, name: checked.data, slug, timezone, currency })
      void navigate(`/opening/${id}`, { replace: true })
    } catch (error) {
      if (error instanceof ApiError && error.code === 'slug_taken') setErrors({ slug: error.message })
      else setErrors({ form: problemText(error) })
    }
    setBusy(false)
  }

  // An earlier try worked after all, although its answer was lost.
  if (companies?.some((one) => one.id === id)) return <Navigate to={`/opening/${id}`} replace />

  if (!companies) return <Splash />
  const first = companies.length === 0
  return (
    <AuthPage
      title={first ? 'Create your company' : 'Create a company'}
      intro={
        first
          ? 'You can invite your colleagues next. If they already have a company here, open the link in their invitation instead.'
          : 'It is separate from your other companies. You will be its admin.'
      }
      footer={
        first ? (
          <p>
            Signed in as {session.account?.email}.{' '}
            <button type="button" className="link" onClick={signOut}>
              Sign out
            </button>
          </p>
        ) : null
      }
    >
      <AuthForm errors={errors} onSubmit={() => void submit()}>
        <Input
          label="Company name"
          autoComplete="organization"
          autoFocus
          value={name}
          error={errors.name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          label="Web address"
          spellCheck={false}
          autoCapitalize="none"
          value={slug}
          error={errors.slug}
          help={`Its links start with /c/${slug || 'your-company'}. It cannot be changed later.`}
          onChange={(e) => setOwnSlug(e.target.value)}
        />
        <div className="two">
          <Select label="Time zone" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll('_', ' ')}
              </option>
            ))}
          </Select>
          <Select
            label="Currency"
            value={currency}
            error={errors.currency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            <option value="">Choose one</option>
            {money.map(({ code, name }) => (
              <option key={code} value={code}>
                {name} ({code})
              </option>
            ))}
          </Select>
        </div>
        <FormProblem>
          {signInNeeded ? 'Your session has ended. Sign in again to create a company.' : errors.form}
        </FormProblem>
        <div className="auth-actions">
          {signInNeeded ? (
            <SignInLink />
          ) : (
            <OnlineOnly reason="You're offline. Creating a company needs a connection.">
              <Button type="submit" variant="primary" busy={busy}>
                Create company
              </Button>
            </OnlineOnly>
          )}
          {!first && (
            <Link className="ui-btn ui-btn-quiet" to="/">
              Cancel
            </Link>
          )}
        </div>
      </AuthForm>
    </AuthPage>
  )
}
