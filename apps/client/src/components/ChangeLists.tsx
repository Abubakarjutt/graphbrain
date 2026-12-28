import { can } from '@graphbrain/domain'
import { Button, Icon, useToast } from '@graphbrain/ui'
import { useMemo } from 'react'
import { useNavigate } from 'react-router'
import { dismissRefusal, undoDismissal } from '../data/actions'
import type { Change, Names, Refusal, Waiting } from '../lib/changes'
import { companyPath, useCompanies } from '../lib/company'
import { problemText } from '../lib/problem'
import { useDb, useRows } from '../lib/rows'

type Named = { id: string; org_id: string; name: string; key?: string | null; task?: 0 | 1 }

/**
 * Whom or what a change is about, in whichever company. Null until it is read. Departments
 * whose creation was refused are only in the changes.
 */
function useSubjects(lists: { changes: Change[] }[]) {
  const taskIds = JSON.stringify([...new Set(lists.flatMap(({ changes }) => changes.flatMap(({ aboutId }) => aboutId ?? [])))].sort())
  const people = useRows<Named>(
    `select m.id, m.org_id, coalesce(p.full_name, m.full_name) as name
      from memberships m left join profiles p on p.id = m.user_id`,
  )
  const departments = useRows<Named>('select id, org_id, name from departments')
  const inProjects = useRows<Named>(
    `select id, org_id, name, key, 0 as task from projects union all select id, org_id, name, null, 0 from project_statuses
      union all select id, org_id, name, null, 0 from project_labels
      union all select t.id, t.org_id, t.title, p.key, 1 from tasks t left join projects p on p.id = t.project_id
        where t.id in (select value from json_each(?))`,
    [taskIds],
  )
  const companies = useCompanies()
  return useMemo(() => {
    if (!people || !departments) return null
    const things = new Map(inProjects?.map((row) => [row.id, row]))
    const [person, department] = [people, departments].map((rows) => new Map(rows?.map((row) => [row.id, row])))
    const refused = new Map(lists.flatMap(({ changes }) => changes).map((change) => [change.name && change.departmentId, change.name]))
    const names: Names = (id) => (id ? (person!.get(id)?.name ?? department!.get(id)?.name ?? things.get(id)?.name ?? refused.get(id)) : undefined)
    const subjectOf = (change: Change | undefined) => {
      const one = person!.get(change?.membershipId ?? '')
      const place = department!.get(change?.departmentId ?? '')
      const thing = things.get(change?.aboutId ?? '')
      const row = one ?? place
      const company = companies?.find(({ id }) => id === (row?.org_id ?? thing?.org_id ?? change?.companyId))
      const settings = !row && change?.companyId && company && can(company.role, 'org.editSettings') ? '/settings' : undefined
      const path = row ? `/${one ? 'people' : 'departments'}/${row.id}` : thing?.key ? `/p/${thing.key}${thing.task ? `/${thing.id}` : ''}` : settings
      return {
        name: one?.name ?? place?.name ?? thing?.name ?? change?.name ?? (change?.own ? 'Your profile' : row ? undefined : company?.name) ?? 'A change',
        /** Null for those that are the same in all companies, or in one this person left. */
        company: change?.own ? null : (company?.name ?? null),
        page: company && path && companyPath(company, path),
        open: one ? 'Open person' : place ? 'Open department' : thing?.key ? (thing.task ? 'Open task' : 'Open project') : 'Open settings',
      }
    }
    return { subjectOf, names }
  }, [people, departments, inProjects, companies, lists])
}

type Subjects = NonNullable<ReturnType<typeof useSubjects>>

/** Which company, for somebody with several. */
function Where({ company }: { company: string | null }) {
  const several = (useCompanies()?.length ?? 0) > 1
  return several && company ? <span className="faint"> · {company}</span> : null
}

function WaitingItem({ waiting: { changes }, subjects }: { waiting: Waiting; subjects: Subjects }) {
  const { name, company } = subjects.subjectOf(changes[0])
  return (
    <li>
      <b>{name}</b>
      <Where company={company} />
      <br />
      {changes.map((change) => change.done(subjects.names)).join(', ') || 'Changed'}
    </li>
  )
}

/** What waits for upload. */
export function QueuedChanges({ waiting, most = Infinity }: { waiting: Waiting[]; most?: number }) {
  const subjects = useSubjects(waiting)
  if (waiting.length === 0 || !subjects) return null
  return (
    <ul className="changes">
      {waiting.slice(0, most).map((one) => (
        <WaitingItem key={one.id} waiting={one} subjects={subjects} />
      ))}
      {waiting.length > most && <li>and {waiting.length - most} more</li>}
    </ul>
  )
}

/** What signing out would lose: what waits, and what the server could not even record. */
export function LostChanges({ waiting, refusals }: { waiting: Waiting[]; refusals: Refusal[] }) {
  const subjects = useSubjects(useMemo(() => [...waiting, ...refusals], [waiting, refusals]))
  if (!subjects) return null
  return (
    // Can be scrolled with the keyboard.
    <ul className="changes changes-lost" tabIndex={0} aria-label="Changes that would be lost">
      {waiting.map((one) => (
        <WaitingItem key={one.id} waiting={one} subjects={subjects} />
      ))}
      {refusals.map(({ id, changes, reason }) => {
        const { name, company } = subjects.subjectOf(changes[0])
        return (
          <li key={id}>
            <b>{name}</b>
            <Where company={company} />
            <br />
            {changes.map((change) => change.refused(subjects.names)).join(', ') || 'Not saved'}
            <Typed changes={changes} />
            <p>{reason}</p>
          </li>
        )
      })}
    </ul>
  )
}

/** What the server did not take, and why. */
export function RefusedChanges({ refusals, onLeave }: { refusals: Refusal[]; onLeave?: () => void }) {
  const subjects = useSubjects(refusals)
  const navigate = useNavigate()
  const dismiss = useDismiss()
  if (!subjects) return null
  const { subjectOf, names } = subjects
  return (
    <ul className="changes">
      {refusals.map(({ id, ids, changes, reason }) => {
        const { name, company, page, open } = subjectOf(changes[0])
        return (
          <li key={id}>
            <b>{name}</b>
            <Where company={company} />
            <br />
            <span className="changes-what">
              {changes.map((change) => change.refused(names)).join(', ') || 'Not saved'}
            </span>
            <Typed changes={changes} />
            <p>{reason}</p>
            <div className="changes-actions">
              <CopyTyped changes={changes} />
              {page && (
                <Button
                  onClick={() => {
                    onLeave?.()
                    void navigate(page)
                  }}
                >
                  {open}
                </Button>
              )}
              <Button variant="quiet" onClick={() => dismiss(ids)}>
                Dismiss
              </Button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/** What was written, where the words do not have it. */
const Typed = ({ changes }: { changes: Change[] }) =>
  changes
    .filter(({ long }) => long)
    .map(({ key, text }) => (
      <blockquote key={key} className="changes-text" tabIndex={0} aria-label="Your text">
        {text}
      </blockquote>
    ))

function CopyTyped({ changes }: { changes: Change[] }) {
  const toast = useToast()
  const typed = changes.flatMap(({ text }) => text ?? []).join('\n\n')
  if (!typed) return null
  return (
    <Button
      onClick={() =>
        void navigator.clipboard.writeText(typed).then(
          () => toast('Text copied'),
          () => toast('Copying is not allowed in this browser'),
        )
      }
    >
      Copy text
    </Button>
  )
}

function useDismiss() {
  const db = useDb()
  const toast = useToast()
  const failed = (error: unknown) => toast(problemText(error))
  const undo = (ids: string[]) => void undoDismissal(db, ...ids).catch(failed)
  return (ids: string[]) =>
    void dismissRefusal(db, ...ids).then(() => toast('Dismissed', { label: 'Undo', run: () => undo(ids) }), failed)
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
  return mine.map(({ id, ids, changes, reason }) => (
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
        <Typed changes={changes.filter(about)} />
        <CopyTyped changes={changes.filter(about)} />
      </span>
      <Button variant="quiet" onClick={() => dismiss(ids)}>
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
