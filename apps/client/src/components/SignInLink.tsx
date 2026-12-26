import { Link, useLocation } from 'react-router'
import { useDataState } from '../data/client'
import { withNext } from '../lib/paths'

/** Whether the server ended the session of whoever uses this device, so that nothing syncs. */
export function useSignInNeeded(): boolean {
  const data = useDataState()
  return data.phase === 'open' && data.signInNeeded
}

/** Leads to signing in, and back to this page. */
export function SignInLink() {
  const { pathname, search } = useLocation()
  return (
    <Link className="ui-btn ui-btn-primary" to={withNext('/sign-in', pathname + search)}>
      Sign in
    </Link>
  )
}
