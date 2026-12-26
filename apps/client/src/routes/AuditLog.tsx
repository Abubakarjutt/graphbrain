import {
  Button,
  EmptyState,
  Icon,
  ListHints,
  SidePanel,
  Table,
  type Column,
  type SidePanelHandle,
  type TableHandle,
} from '@graphbrain/ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { SettingsTabs } from '../components/SettingsTabs'
import { Page } from '../components/Shell'
import { dateTime, describe, type AuditEvent, type AuditRow } from '../lib/audit'
import { companyPath, plural, useCompany } from '../lib/company'
import { useRows } from '../lib/rows'
import { useArrowsInto } from '../lib/shortcuts'

const COLUMNS_SQL = 'select id, actor_id, action, entity, entity_id, before, after, at from audit_events'
const NEWEST = `${COLUMNS_SQL} where org_id = ? order by at desc, id limit ?`
const ONE = `${COLUMNS_SQL} where org_id = ? and id = ?`
const PEOPLE = `select m.id, m.user_id, coalesce(p.full_name, m.full_name) as name, m.email
  from memberships m left join profiles p on p.id = m.user_id where m.org_id = ?`
const DEPARTMENTS = 'select id, name from departments where org_id = ?'
const COMPANY = 'select id, name from orgs where id = ?'

/** More than fits on a screen, and few enough to draw at once. */
const STEP = 200

/** `system`: nobody signed in did it. */
type Author = { name: string; email?: string; system?: true }
type Shown = AuditEvent & { by: Author }
const SYSTEM: Author = { name: 'System', system: true }

const ByName = ({ by }: { by: Author }) => <span className={by.system ? 'faint' : undefined}>{by.name}</span>
const COLUMNS: Column<Shown>[] = [
  {
    key: 'change',
    header: 'Change',
    cell: ({ subject, what }) => (
      <span className="audit-what">
        <b>{subject}</b> <span>{what}</span>
      </span>
    ),
  },
  { key: 'by', header: 'By', width: { base: '22%', 640: '28%' }, hideBelow: 480, cell: ({ by }) => <ByName by={by} /> },
  { key: 'at', header: 'When', width: { base: '176px', 480: '45%' }, cell: (event) => dateTime(event.at) },
]
const rowKey = ({ id }: Shown) => id

/** `/settings/audit` and `/settings/audit/:eventId`: who changed what, newest first. For admins. */
export function AuditLog() {
  const company = useCompany()
  const { eventId } = useParams()
  const navigate = useNavigate()
  const table = useRef<TableHandle>(null)
  const panel = useRef<SidePanelHandle>(null)
  const [limit, setLimit] = useState(STEP)
  // One more than is shown, to know whether there are more.
  const read = useRows<AuditRow>(NEWEST, [company.id, limit + 1])
  // Those from before stay while a longer list is read.
  const [last, setLast] = useState(read)
  if (read && read !== last) setLast(read)
  const rows = read ?? last
  const linked = useRows<AuditRow>(ONE, [company.id, eventId ?? ''])
  const people = useRows<{ id: string; user_id: string; name: string; email: string }>(PEOPLE, [company.id])
  const departments = useRows<{ id: string; name: string }>(DEPARTMENTS, [company.id])
  const companies = useRows<{ id: string; name: string }>(COMPANY, [company.id])

  const show = useMemo(() => {
    if (!people || !departments || !companies) return null
    const names = new Map([...people, ...departments, ...companies].map(({ id, name }) => [id, name]))
    const users = new Map(people.map(({ user_id, name, email }) => [user_id, { name, email }]))
    return (row: AuditRow): Shown => ({
      ...describe(row, (id) => names.get(id ?? '')),
      by: row.actor_id ? (users.get(row.actor_id) ?? { name: 'Somebody no longer listed' }) : SYSTEM,
    })
  }, [people, departments, companies])
  const events = useMemo(() => show && rows?.slice(0, limit).map(show), [rows, show, limit])
  const at = events?.findIndex(({ id }) => id === eventId) ?? -1
  const beyond = linked?.[0]
  const open = events?.[at] ?? (beyond && show?.(beyond))

  const path = companyPath(company, '/settings/audit')
  const go = useCallback(
    (id: string) => void navigate(`${path}/${id}`, { replace: eventId !== undefined }),
    [navigate, path, eventId],
  )
  useArrowsInto(() => table.current?.focusRow())
  const openId = open?.id
  useEffect(() => {
    if (openId && document.activeElement === document.body) table.current?.focusRow(openId)
  }, [openId])

  return (
    <Page
      title="Settings"
      actions={<SettingsTabs />}
      offlineNote="You see the log as it was at the last sync. Your own changes appear in it after they upload."
      panel={
        open && (
          <SidePanel
            ref={panel}
            label="Audit entry"
            title={open.subject}
            subtitle={open.what}
            position={at < 0 ? undefined : `${at + 1} of ${events!.length}`}
            stepLabels={['Newer entry', 'Older entry']}
            onStep={(by) => {
              const next = events?.[at + by]
              if (next) go(next.id)
            }}
            onClose={() => void navigate(path)}
            returnFocus={() => table.current?.focusRow()}
          >
            <dl className="facts">
              <dt>By</dt>
              <dd className="audit-by">
                <ByName by={open.by} />
                {open.by.email && <span className="faint">{open.by.email}</span>}
              </dd>
              <dt>When</dt>
              <dd>{dateTime(open.at, 'long')}</dd>
            </dl>
            {open.fields.length > 0 && (
              <>
                <h3 className="panel-heading">Details</h3>
                <dl className="facts">
                  {open.fields.map(({ label, before, after }) => (
                    <div key={label} className="facts-row">
                      <dt>{label}</dt>
                      <dd>
                        {before !== null && (
                          <>
                            <span className="ui-sr">Before: </span>
                            <span className="audit-before">{before}</span>
                          </>
                        )}
                        {before !== null && after !== null && <Icon name="right" />}
                        {after !== null && (
                          <>
                            <span className="ui-sr">After: </span>
                            <span>{after}</span>
                          </>
                        )}
                        {after === null && before !== null && <span className="faint">(removed)</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </SidePanel>
        )
      }
    >
      {events && (
        <>
          <Table
            ref={table}
            label="Audit log"
            columns={COLUMNS}
            rows={events}
            rowKey={rowKey}
            openId={openId ?? null}
            onOpen={go}
            onEnterOpen={() => panel.current?.focusHeading()}
            onMove={(id) => {
              if (open) go(id)
            }}
            empty={
              <EmptyState title="Nothing in the last 90 days">
                Changes to people, departments, invitations and settings appear here. Older entries are kept on the server.
              </EmptyState>
            }
          />
          {rows && rows.length > limit && (
            <div className="audit-more">
              <Button onClick={() => setLimit(limit + STEP)}>Show older entries</Button>
            </div>
          )}
          {events.length > 0 && (
            <ListHints>
              {rows && rows.length > limit ? `Newest ${events.length}` : plural(events.length, 'entry', 'entries')}, last 90
              days
            </ListHints>
          )}
        </>
      )}
    </Page>
  )
}
