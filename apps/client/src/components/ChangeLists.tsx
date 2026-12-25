import { Button, Icon, useToast } from '@graphbrain/ui'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { dismissRefusal } from '../data/actions'
import { useChanges, type Change, type Names, type Refusal } from '../lib/changes'
import { companyPath, plural, useCompanies } from '../lib/company'
import { problemText } from '../lib/problem'
import { useDb, useRows } from '../lib/rows'

const MOST = 6
const NONE: Refusal[] = []

type Named = { id: string; org_id: string; name: string }

/**
 * Whom or what a change is about, in whichever company. Null until it is read. Departments
 * whose creation was refused are only in `refusals`.
 */
function useSubjects(refusals: Refusal[] = NONE) {
  const people = useRows<Named>(
    `select m.id, m.org_id, coalesce(p.full_name, m.full_name) as name
      from memberships m left join profiles p on p.id = m.user_id`,
  )
  const departments = useRows<Named>('select id, org_id, name from departments')
  const companies = useCompanies()
  return useMemo(() => {
    if (!people || !departments) return null
    const [person, department] = [people, departments].map((rows) => new Map(rows?.map((row) => [row.id, row])))
    const refused = new Map(refusals.flatMap(({ changes }) => changes).map((change) => [change.name && change.departmentId, change.name]))
    const names: Names = (id) => (id ? (person!.get(id)?.name ?? department!.get(id)?.name ?? refused.get(id)) : undefined)
    const subjectOf = ({ membershipId, departmentId, name }: Change) => {
      const one = person!.get(membershipId ?? '')
      const place = department!.get(departmentId ?? '')
      const row = one ?? place
      const company = companies?.find(({ id }) => id === row?.org_id)
      return {
        name: one?.name ?? place?.name ?? name,
        page: row && company && companyPath(company, `/${one ? 'people' : 'departments'}/${row.id}`),
        isPerson: Boolean(one),
      }
    }
    return { subjectOf, names }
  }, [people, departments, companies, refusals])
}

/** What waits for upload. */
export function QueuedChanges() {
  const { queued } = useChanges()
  const subjects = useSubjects()
  if (queued.length === 0 || !subjects) return null
  return (
    <ul className="changes">
      {queued.slice(0, MOST).map((change) => (
        <li key={change.key}>
          <b>{subjects.subjectOf(change).name}</b>
          <br />
          {change.done(subjects.names)}
        </li>
      ))}
      {queued.length > MOST && <li>and {plural(queued.length - MOST, 'more', 'more')}</li>}
    </ul>
  )
}

/** What the server did not take, and why. */
export function RefusedChanges({ onLeave }: { onLeave: () => void }) {
  const { refusals } = useChanges()
  const subjects = useSubjects(refusals)
  const navigate = useNavigate()
  const dismiss = useDismiss()
  if (!subjects) return null
  const { subjectOf, names } = subjects
  return (
    <ul className="changes">
      {refusals.map((refusal) => {
        const first = refusal.changes[0]
        const { name, page, isPerson } = first ? subjectOf(first) : { name: '', page: undefined, isPerson: false }
        return (
          <li key={refusal.id}>
            <b>{name || 'A change'}</b>
            <br />
            <span className="changes-what">
              {refusal.changes.map((change) => change.refused(names)).join(', ') || 'Not saved'}
            </span>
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
  const mine = refusals.filter(({ changes }) => changes.some(about))
  return (
    <>
      {pending && (
        <div className="panel-note">
          <Icon name="upload" />
          <span>Changes are saved on this device. They upload when you&apos;re online.</span>
        </div>
      )}
      {mine.length > 0 && <Refused mine={mine} all={refusals} about={about} />}
    </>
  )
}

function Refused({ mine, all, about }: { mine: Refusal[]; all: Refusal[]; about: (change: Change) => boolean }) {
  const dismiss = useDismiss()
  const names = useSubjects(all)?.names
  if (!names) return null
  return mine.map(({ id, changes, reason }) => (
    <div key={id} className="panel-note panel-note-bad" role="status">
      <Icon name="alert" />
      <span>
        <b>
          {changes
            .filter(about)
            .map((change) => change.refused(names))
            .join(', ')}
          .
        </b>{' '}
        {reason}
      </span>
      <Button variant="quiet" onClick={() => dismiss(id)}>
        Dismiss
      </Button>
    </div>
  ))
}

/** Beside a name in a list. */
export const PendingMark = () => (
  <span className="pending-mark" title="Saved on this device, not uploaded yet">
    <Icon name="upload" />
    <span className="ui-sr">Not uploaded yet</span>
  </span>
)
