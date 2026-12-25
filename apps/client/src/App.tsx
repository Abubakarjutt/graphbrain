import { can } from '@graphbrain/domain'
import { Button, ToastProvider } from '@graphbrain/ui'
import { useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router'
import './app.css'
import { AuthPage, Splash } from './components/AuthPage'
import { CompanyRoute } from './components/Shell'
import { SignOutProvider, useSignOut } from './components/SignOut'
import { useDataClient, useDataState, type DataState } from './data/client'
import { CompaniesProvider, useCompany } from './lib/company'
import { safePath, withNext } from './lib/paths'
import { DbContext } from './lib/rows'
import { lastCompany } from './lib/settings'
import { AcceptInvite } from './routes/AcceptInvite'
import { CreateCompany } from './routes/CreateCompany'
import { Departments } from './routes/Departments'
import { Home } from './routes/Home'
import { LinkCallback } from './routes/LinkCallback'
import { NotBuilt } from './routes/NotBuilt'
import { People } from './routes/People'
import { SignIn } from './routes/SignIn'
import { SignUp } from './routes/SignUp'
import { Opening, Start } from './routes/Start'

export function App() {
  return (
    <ToastProvider>
      <SignOutProvider>
        <Phases />
      </SignOutProvider>
    </ToastProvider>
  )
}

/** What can be seen depends on the local data, never on the network. */
function Phases() {
  const data = useDataState()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [wasIn, setWasIn] = useState(false)
  if (!wasIn && data.phase !== 'starting' && data.phase !== 'signed_out') setWasIn(true)
  const before = useRef<DataState['phase'] | null>(null)
  useEffect(() => {
    if (data.phase === 'starting') return
    if (data.phase === 'signed_out') {
      lastCompany.set(null)
      // After a sign-out the next person may be another one. An invitation can be for them.
      const leaving = before.current !== null && before.current !== 'signed_out'
      if (leaving && !pathname.startsWith('/invite/')) void navigate('/sign-in', { replace: true })
    }
    before.current = data.phase
  }, [data.phase, pathname, navigate])

  switch (data.phase) {
    case 'starting':
      return <Splash />
    case 'signed_out':
      return (
        <Routes>
          <Route path="/sign-in" element={<SignIn />} />
          <Route path="/sign-up" element={<SignUp />} />
          <Route path="/invite/:token" element={<AcceptInvite />} />
          <Route path="/auth/callback" element={<LinkCallback />} />
          <Route path="*" element={wasIn ? <Navigate to="/sign-in" replace /> : <ToSignIn />} />
        </Routes>
      )
    case 'locked':
      return <OnlySignIn page={<SignIn key={data.userId} reason="locked" email={data.email} />} />
    case 'failed':
      if (data.userId === null) return <OnlySignIn page={<SignIn reason="unreadable" />} />
      return <DataFailed error={data.error} />
    case 'open':
      return (
        <DbContext value={data.db}>
          <CompaniesProvider userId={data.userId}>
            <SignedIn data={data} />
          </CompaniesProvider>
        </DbContext>
      )
  }
}

/** Keeps the address, so that the same page opens after signing in. */
const OnlySignIn = ({ page }: { page: React.ReactElement }) => (
  <Routes>
    <Route path="/auth/callback" element={<LinkCallback />} />
    <Route path="*" element={page} />
  </Routes>
)

function ToSignIn() {
  const { pathname, search } = useLocation()
  return <Navigate to={withNext('/sign-in', pathname + search)} replace />
}

function SignedIn({ data }: { data: Extract<DataState, { phase: 'open' }> }) {
  const { session } = useDataClient()
  return (
    <Routes>
      <Route path="/" element={<Start />} />
      <Route
        path="/sign-in"
        element={
          data.signInNeeded ? <SignIn reason="ended" email={session.account?.email} /> : <ToNext />
        }
      />
      <Route path="/sign-up" element={<ToNext />} />
      <Route path="/auth/callback" element={<LinkCallback />} />
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route path="/new-company" element={<CreateCompany />} />
      <Route path="/opening/:orgId" element={<Opening />} />
      <Route path="/c/:slug" element={<CompanyRoute />}>
        <Route index element={<Home />} />
        <Route path="people/:personId?" element={<People />} />
        <Route path="departments/:departmentId?" element={<Departments />} />
        <Route path="settings" element={<AdminOnly />} />
        <Route path="*" element={<Navigate to=".." replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

const AdminOnly = () =>
  can(useCompany().role, 'org.editSettings') ? <NotBuilt title="Settings" /> : <Navigate to=".." replace />

function ToNext() {
  const [params] = useSearchParams()
  return <Navigate to={safePath(params.get('next'))} replace />
}

/** The files are untouched, so trying again is safe. */
function DataFailed({ error }: { error: unknown }) {
  const client = useDataClient()
  const signOut = useSignOut()
  useEffect(() => console.error('The local database did not open:', error), [error])
  return (
    <AuthPage
      title="Your data on this device did not open"
      intro="Nothing was deleted. Close other Graphbrain tabs and try again. In a private window, use a normal one: some browsers do not let private windows store data."
    >
      <div className="auth-actions">
        <Button variant="primary" onClick={() => void client.retry()}>
          Try again
        </Button>
        <Button variant="quiet" onClick={signOut}>
          Sign out
        </Button>
      </div>
    </AuthPage>
  )
}
