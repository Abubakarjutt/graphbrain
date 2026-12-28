import { Button } from '@graphbrain/ui'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { openDescription, type OpenDescription } from '../../data/description'
import { canSeeHistory } from '../../data/history'
import { DescriptionEditor } from '../../editor/DescriptionEditor'
import { useCompany } from '../../lib/company'
import { useActor } from '../../lib/directory'
import { useOffline } from '../../lib/online'
import { useRows } from '../../lib/rows'
import { useOpenTask } from './context'
import { HistoryDialog, type HistoryTab } from './HistoryDialog'
import { useHistory } from './useHistory'
import { editedBy } from './words'

/** The text of a task, edited together with others. For each task a new one: give it the task's id as `key`. */
export function Description() {
  const { task, rights, me } = useOpenTask()
  const actor = useActor()
  const [open, setOpen] = useState<OpenDescription | null>(null)
  const { editText } = rights
  const [first] = useState(editText)
  useEffect(() => {
    const description = openDescription(actor, { taskId: task.id, membershipId: me, canEdit: first })
    setOpen(description)
    return () => {
      setOpen(null)
      void description.close()
    }
  }, [actor, task.id, me, first])
  useEffect(() => open?.setCanEdit(editText), [open, editText])
  return (
    <section className="section" aria-labelledby="task-description">
      <div className="section-head">
        <h3 id="task-description">Description</h3>
      </div>
      {open ? <Shown key={task.id} open={open} /> : <div className="editor-wait" />}
    </section>
  )
}

/** Whoever wrote rows, with the time of the last. The server's own rows, in place of many, have no author. */
const AUTHORS = `select author_membership_id as id,
    case when max(created_at is null) then null else max(created_at) end as at
  from task_updates where task_id = ? and author_membership_id is not null and id not in (select id from refused_rows)
  group by author_membership_id`
const WRITTEN = 'select 1 as id, exists (select 1 from task_updates where task_id = ?) as written'

function Shown({ open }: { open: OpenDescription }) {
  const { task, rights, mentionable, me, nameOf, now } = useOpenTask()
  const { doc, problem } = useSyncExternalStore(open.state.subscribe, open.state.get)
  const { role } = useCompany()
  const offline = useOffline()
  const authors = useRows<{ id: string; at: string | null }>(AUTHORS, [task.id])
  const written = useRows<{ written: number }>(WRITTEN, [task.id])?.[0]?.written === 1
  const by = authors && editedBy(authors, { me, nameOf, now })
  const sees = canSeeHistory(role) && written
  const uploaded = task.createdAt !== null
  const history = useHistory(task.id, sees && uploaded && !offline)
  const [tab, setTab] = useState<HistoryTab | null>(null)
  const lost = history.history?.lostText.length ?? 0
  const needs = (what: string) =>
    offline
      ? `You're offline. ${what} on the server, so this needs a connection.`
      : uploaded
        ? undefined
        : 'This task is not uploaded yet, so it has no earlier versions.'
  return (
    <>
      {doc ? (
        <DescriptionEditor
          doc={doc}
          onBinding={open.bind}
          label="Description"
          people={mentionable}
          editable={rights.editText}
          placeholder={rights.editText ? 'Add what somebody needs to know to do this' : 'No description'}
        />
      ) : (
        <div className="editor-wait" />
      )}
      {problem && (
        <p className="ui-error editor-problem" role="alert">
          {problem}
        </p>
      )}
      {(by || sees) && (
        <div className="by-line">
          <span>{by}</span>
          {sees && (
            <span>
              {lost > 0 && (
                <Button variant="quiet" icon="alert" unavailable={needs('Missing text is')} onClick={() => setTab('missing')}>
                  Missing text
                </Button>
              )}
              <Button variant="quiet" icon="clock" unavailable={needs('Earlier versions are')} onClick={() => setTab('versions')}>
                Earlier versions
              </Button>
            </span>
          )}
        </div>
      )}
      {tab && doc && <HistoryDialog state={history} doc={doc} tab={tab} onTab={setTab} onClose={() => setTab(null)} />}
    </>
  )
}
