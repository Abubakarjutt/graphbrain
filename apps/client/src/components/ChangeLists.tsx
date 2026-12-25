import { Button, Icon, useToast } from '@graphbrain/ui'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { dismissRefusal } from '../data/actions'
import { useChanges, type Change, type Refusal } from '../lib/changes'
import { companyPath, plural, useCompanies } from '../lib/company'
import { problemText } from '../lib/problem'
import { useDb, useRows } from '../lib/rows'

const MOST = 6

type Named = { id: string; org_id: string; name: string }

/** Whom or what a change is about, in whichever company. */
function useSubjects() {
  const people = useRows<Named>(
    `select m.id, m.org_id, coalesce(p.full_name, m.full_name) as name
      from memberships m left join profiles p on p.id = m.user_id`,
  )
  const departments = useRows<Named>('select id, org_id, name from departments')
  const companies = useCompanies()
  return useMemo(() => {
    const [person, department] = [people, departments].map((rows) => new Map(rows?.map((row) => [row.id, row])))
    return ({ membershipId, departmentId }: Change) => {
      const one = person!.get(membershipId ?? '')
      const place = department!.get(departmentId ?? '')
      const row = one ?? place
      const company = companies?.find(({ id }) => id === row?.org_id)
      return {
        /** "Yuki Abernathy", or "Yuki Abernathy, Design". */
        name: [one?.name, place?.name].filter(Boolean).join(', '),
        page: row && company && companyPath(company, `/${one ? 'people' : 'departments'}/${row.id}`),
        isPerson: Boolean(one),
      }
    }
  }, [people, departments, companies])
}

/** What waits for upload. */
export function QueuedChanges() {
  const { queued } = useChanges()
  const subjectOf = useSubjects()
  if (queued.length === 0) return null
  return (
    <ul className="changes">
      {queued.slice(0, MOST).map((change) => (
        <li key={change.key}>
          <b>{subjectOf(change).name}</b>
          <br />
          {change.done}
        </li>
      ))}
      {queued.length > MOST && <li>and {plural(queued.length - MOST, 'more', 'more')}</li>}
    </ul>
  )
}

/** What the server did not take, and why. */
export function RefusedChanges({ onLeave }: { onLeave: () => void }) {
  const { refusals } = useChanges()
  const subjectOf = useSubjects()
  const navigate = useNavigate()
  const dismiss = useDismiss()
  return (
    <ul className="changes">
      {refusals.map((refusal) => {
        const first = refusal.changes[0]
        const { name, page, isPerson } = first ? subjectOf(first) : { name: '', page: undefined, isPerson: false }
        return (
          <li key={refusal.id}>
            <b>{name || 'A change'}</b>
            <br />
            {refusal.changes.map((change) => change.refused).join(', ') || 'Not saved'}
            <p>{refusal.reason}</p>
            <div className="changes-actions">
              {page && (
                <Button
                  onClick={() => {
                    onLeave()
                    void navigate(page)
                  }}
                >
                  {isPerson ? 'Open person' : 'Open department'}
                </Button>
              )}
              <Button variant="quiet" onClick={() => dismiss(refusal.id)}>
                Dismiss
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

function useDismiss() {
  const db = useDb()
  const toast = useToast()
  return (id: string) =>
    void dismissRefusal(db, id).then(
      () => toast('Dismissed'),
      (error: unknown) => toast(problemText(error)),
    )
}

/** At the top of a panel: what is not uploaded yet, and what was refused, about this one. */
export function AboutChanges({
  pending,
  refusals,
  about,
}: {
  pending: boolean
  refusals: Refusal[]
  about: (change: Change) => boolean
}) {
  const dismiss = useDismiss()
  const mine = refusals.filter(({ changes }) => changes.some(about))
  return (
    <>
      {pending && (
        <div className="panel-note">
          <Icon name="upload" />
          <span>Changes are saved on this device. They upload when you&apos;re online.</span>
        </div>
      )}
      {mine.map(({ id, changes, reason }) => (
        <div key={id} className="panel-note panel-note-bad" role="status">
          <Icon name="alert" />
          <span>
            <b>{changes.filter(about).map((change) => change.refused).join(', ')}.</b> {reason}
          </span>
          <Button variant="quiet" onClick={() => dismiss(id)}>
            Dismiss
          </Button>
        </div>
      ))}
    </>
  )
}

/** Beside a name in a list. */
export const PendingMark = () => (
  <span className="pending-mark" title="Saved on this device, not uploaded yet">
    <Icon name="upload" />
    <span className="ui-sr">Not uploaded yet</span>
  </span>
)
