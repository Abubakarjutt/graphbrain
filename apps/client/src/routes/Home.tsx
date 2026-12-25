import { can } from '@graphbrain/domain'
import { Avatar, Button, Icon, type IconName } from '@graphbrain/ui'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Page } from '../components/Shell'
import { useSignOut } from '../components/SignOut'
import { companyPath, plural, ROLE_NAMES, useCompany } from '../lib/company'
import { usePendingCount, useRows } from '../lib/rows'

type Invitation = { id: string; email: string; role: keyof typeof ROLE_NAMES; expires_at: string }
const INVITATIONS = `select id, email, role, expires_at from invitations
  where org_id = ? and accepted_at is null and revoked_at is null order by expires_at, id`
const REFUSED = `select 1 as id,
    (select count(*) from write_rejections where dismissed_at is null)
    + (select count(*) from unsent_changes where dismissed_at is null) as n`

const DAY = 24 * 60 * 60 * 1000

/** Your own profile, and what waits for you or for the server. */
export function Home() {
  const company = useCompany()
  const signOut = useSignOut()
  const pending = usePendingCount()
  const refused = useRows<{ n: number }>(REFUSED)?.[0]?.n ?? 0
  const invited = can(company.role, 'people.invite')
  const all = useRows<Invitation>(INVITATIONS, [company.id])
  const now = Date.now()
  // Old ones are never deleted, so leave out what has expired.
  const invitations = invited ? (all?.filter((one) => Date.parse(one.expires_at) > now) ?? []) : []
  const { fullName, title, email, role, personTimezone } = company
  return (
    <Page title="Home">
      <div className="home">
        <section aria-labelledby="home-profile">
          <h2 id="home-profile" className="ui-sr">
            Your profile
          </h2>
          <div className="home-who">
            <Avatar name={fullName} large />
            <div>
              <p className="home-name">{fullName}</p>
              <p>{title || 'No title yet'}</p>
            </div>
          </div>
          <dl className="facts">
            <dt>Email</dt>
            <dd>{email}</dd>
            <dt>Company</dt>
            <dd>{company.name}</dd>
            <dt>Role</dt>
            <dd>{ROLE_NAMES[role]}</dd>
            <dt>Time zone</dt>
            <dd>{(personTimezone || 'Not set').replaceAll('_', ' ')}</dd>
          </dl>
          <div className="home-actions">
            <Link className="ui-btn" to={companyPath(company, `/people/${company.membershipId}`)}>
              Open your profile
            </Link>
            <Button variant="quiet" onClick={signOut}>
              Sign out
            </Button>
          </div>
        </section>
        <section aria-labelledby="home-pending">
          <h2 id="home-pending">Pending</h2>
          {pending + refused + invitations.length === 0 ? (
            <p className="home-none">Nothing is waiting. Unsent changes{invited ? ' and open invitations' : ''} appear here.</p>
          ) : (
            <ul className="pending">
              {refused > 0 && (
                <Item icon="alert" tone="bad" title={`${plural(refused, 'change was', 'changes were')} not accepted`}>
                  The server refused {refused === 1 ? 'it' : 'them'}
                </Item>
              )}
              {pending > 0 && (
                <Item icon="upload" tone="warn" title={`${plural(pending, 'change')} to upload`}>
                  Saved on this device
                </Item>
              )}
              {invitations.map((one) => (
                <Item key={one.id} icon="mail" title={one.email}>
                  Invited as {ROLE_NAMES[one.role] ?? one.role},{' '}
                  {plural(Math.ceil((Date.parse(one.expires_at) - now) / DAY), 'day')} left
                </Item>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  )
}

function Item({
  icon,
  tone = '',
  title,
  children,
}: {
  icon: IconName
  tone?: string
  title: string
  children: ReactNode
}) {
  return (
    <li>
      <Icon name={icon} className={tone} />
      <span className="ui-trunc">{title}</span>
      <span className="pending-detail">{children}</span>
    </li>
  )
}
