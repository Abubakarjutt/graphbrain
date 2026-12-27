import { can } from '@graphbrain/domain'
import { Button, Icon, type IconName } from '@graphbrain/ui'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { PersonAvatar } from '../components/PersonAvatar'
import { Page } from '../components/Shell'
import { useSignOut } from '../components/SignOut'
import { companyPath, plural, ROLE_NAMES, useCompany } from '../lib/company'
import { daysLeft, INVITATIONS } from '../lib/directory'
import { useNow } from '../lib/now'
import { usePendingCount, useRows } from '../lib/rows'
import { timezoneLabel } from '../lib/timezones'

type Invitation = { id: string; email: string; role: keyof typeof ROLE_NAMES; expires_at: string }
const REFUSED = `select 1 as id,
    (select count(*) from write_rejections where dismissed_at is null)
    + (select count(*) from unsent_changes where dismissed_at is null)
    + (select count(*) from pending_files where error is not null and dismissed_at is null) as n`

/** Your own profile, and what waits for you or for the server. */
export function Home() {
  const company = useCompany()
  const signOut = useSignOut()
  const pending = usePendingCount()
  const refused = useRows<{ n: number }>(REFUSED)?.[0]?.n ?? 0
  const invited = can(company.role, 'people.invite')
  const all = useRows<Invitation>(INVITATIONS, [company.id])
  const now = useNow()
  const invitations = invited ? (all?.filter((one) => daysLeft(one.expires_at, now) > 0) ?? []) : []
  const unsynced = companyPath(company, '/unsynced')
  const { fullName, title, email, role, personTimezone, photo } = company
  return (
    <Page title="Home">
      <div className="home">
        <section aria-labelledby="home-profile">
          <h2 id="home-profile" className="ui-sr">
            Your profile
          </h2>
          <div className="home-who">
            <PersonAvatar name={fullName} path={photo} large />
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
            <dd>{timezoneLabel(personTimezone || 'Not set')}</dd>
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
                <Item icon="alert" tone="bad" to={unsynced} title={`${plural(refused, 'change was', 'changes were')} not accepted`}>
                  See why
                </Item>
              )}
              {pending > 0 && (
                <Item icon="upload" tone="warn" to={unsynced} title={`${plural(pending, 'change')} to upload`}>
                  Saved on this device
                </Item>
              )}
              {invitations.map((one) => (
                <Item key={one.id} icon="mail" title={one.email}>
                  Invited as {ROLE_NAMES[one.role] ?? one.role},{' '}
                  {plural(daysLeft(one.expires_at, now), 'day')} left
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
  to,
  title,
  children,
}: {
  icon: IconName
  tone?: string
  to?: string
  title: string
  children: ReactNode
}) {
  return (
    <li>
      <Icon name={icon} className={tone} />
      {to ? (
        <Link className="link ui-trunc" to={to}>
          {title}
        </Link>
      ) : (
        <span className="ui-trunc">{title}</span>
      )}
      <span className="pending-detail">{children}</span>
    </li>
  )
}
