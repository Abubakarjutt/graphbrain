import { Button } from '@graphbrain/ui'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { AuthPage, Splash } from '../components/AuthPage'
import { SignInLink, useSignInNeeded } from '../components/SignInLink'
import { useSignOut } from '../components/SignOut'
import { companyPath, useCompanies, useCompaniesComplete } from '../lib/company'
import { KeychainError, keychainStore } from '../lib/desktop'
import { useOffline } from '../lib/online'
import { lastCompany } from '../lib/settings'
import { UnsyncedLink } from './UnsyncedChanges'

/** `/`: the company opened last, or creating the first one. */
export function Start() {
  const companies = useCompanies()
  const complete = useCompaniesComplete()
  if (!companies) return <Splash />
  const company = companies.find(({ id }) => id === lastCompany.get()) ?? companies[0]
  if (company) return <Navigate to={companyPath(company)} replace />
  return complete ? <Navigate to="/new-company" replace /> : <FirstSync />
}

/** Until this device has received everything once. */
export function FirstSync() {
  const offline = useOffline()
  const signOut = useSignOut()
  const keychainDenied = useSyncExternalStore(keychainStore.subscribe, keychainStore.get)
  if (useSignInNeeded()) {
    return (
      <AuthPage
        title="Sign in to get your data"
        intro="Your session ended before your data was downloaded to this device."
        footer={<UnsyncedLink />}
      >
        <div className="auth-actions">
          <SignInLink />
          <Button variant="quiet" onClick={signOut}>
            Sign out
          </Button>
        </div>
      </AuthPage>
    )
  }
  if (keychainDenied) {
    return (
      <AuthPage title="Your data could not be downloaded" intro={new KeychainError().message}>
        <Button onClick={signOut}>Sign out</Button>
      </AuthPage>
    )
  }
  if (!offline) return <Splash>Getting your data…</Splash>
  return (
    <AuthPage
      title="Connect once to get started"
      intro="You're offline, and this device has none of your data yet. It is downloaded as soon as you are online. After that Graphbrain works offline too."
      footer={<UnsyncedLink />}
    >
      <Button onClick={signOut}>Sign out</Button>
    </AuthPage>
  )
}

/** `/opening/:orgId`: after creating or joining a company, until sync brings it. */
export function Opening() {
  const { orgId } = useParams()
  const company = useCompanies()?.find(({ id }) => id === orgId)
  const offline = useOffline()
  const signInNeeded = useSignInNeeded()
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 15_000)
    return () => clearTimeout(timer)
  }, [])
  if (company) return <Navigate to={companyPath(company)} replace />
  if (signInNeeded) {
    return (
      <AuthPage
        title="Your company is ready"
        intro="Your session has ended. Sign in again to download the company to this device."
      >
        <SignInLink />
      </AuthPage>
    )
  }
  if (!slow && !offline) return <Splash>Getting your company ready…</Splash>
  return (
    <AuthPage
      title="Your company is ready"
      intro={
        offline
          ? "You're offline. It opens here as soon as this device is online and has downloaded it."
          : 'Downloading it takes longer than usual. It opens here by itself.'
      }
    >
      <Link className="ui-btn" to="/">
        Back to Graphbrain
      </Link>
    </AuthPage>
  )
}
