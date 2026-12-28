import { canDeleteComment } from '@graphbrain/domain'
import { announce, Button, IconButton, useToast } from '@graphbrain/ui'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as Y from 'yjs'
import type { Outcome } from '../../data/actions'
import { addComment, deleteComment, editComment, mentionedIn } from '../../data/comments'
import { canSeeHistory } from '../../data/history'
import { DescriptionEditor, type EditorHandle } from '../../editor/DescriptionEditor'
import type { Person } from '../../editor/mentions'
import { docOf, fromText, lineText, linesOf, mentionedInLines, toText } from '../../editor/written'
import { useCompany } from '../../lib/company'
import { useActor } from '../../lib/directory'
import { useProject } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { PendingMark } from '../ChangeLists'
import { AssigneeMark } from '../project/TaskMarks'
import { Ask } from './Ask'
import { useOpenTask } from './context'
import { Prose } from './Prose'
import { eventWords, timeOf } from './words'

type Comment = {
  id: string
  author: string
  body: string
  mentions: string
  at: string | null
  editedAt: string | null
  deletedAt: string | null
}
// What is not uploaded has no time yet, and is the newest.
const COMMENTS = `select id, author_membership_id as author, body, mentions, created_at as at, edited_at as editedAt, deleted_at as deletedAt
  from comments where task_id = ? order by created_at is null, created_at, id`
type EventRow = { id: string; actor: string | null; field: string; was: string | null; becomes: string | null; at: string }
const EVENTS = `select id, actor_membership_id as actor, field, old_value as was, new_value as becomes, at
  from task_events where task_id = ? order by at, id`

export type TalkTab = 'comments' | 'history'

/** What people said about a task, and what they did with it. Guests see only the first. */
export function Talk({ tab, onTab }: { tab: TalkTab; onTab: (tab: TalkTab) => void }) {
  const { task } = useOpenTask()
  const { role } = useCompany()
  const comments = useRows<Comment>(COMMENTS, [task.id])
  const count = comments?.filter(({ deletedAt }) => deletedAt === null).length || ''
  const sees = canSeeHistory(role)
  return (
    <section className="section" aria-label={sees ? 'Comments and history' : 'Comments'}>
      {sees ? (
        <div className="tabs talk-tabs" role="group" aria-label="Show">
          <button type="button" className="tab" aria-pressed={tab === 'comments'} onClick={() => onTab('comments')}>
            Comments <i>{count}</i>
          </button>
          <button type="button" className="tab" aria-pressed={tab === 'history'} onClick={() => onTab('history')}>
            History
          </button>
        </div>
      ) : (
        <div className="section-head">
          <h3>Comments</h3>
          <span className="faint">{count}</span>
        </div>
      )}
      {sees && tab === 'history' ? <Events /> : comments && <Comments comments={comments} />}
    </section>
  )
}

function Comments({ comments }: { comments: readonly Comment[] }) {
  if (comments.length === 0) return <p className="none talk-none">No comments yet.</p>
  return (
    <ol className="talk">
      {comments.map((comment) => (
        <CommentItem key={comment.id} comment={comment} />
      ))}
    </ol>
  )
}

function useWho() {
  const { directory } = useOpenTask()
  return (id: string | null) => (id && directory.person.get(id)) || { name: 'Somebody not shown to you', photo: null }
}

function CommentItem({ comment }: { comment: Comment }) {
  const { id, author, body, at, editedAt, deletedAt } = comment
  const { me, nameOf, now, closed } = useOpenTask()
  const { rights } = useProject()
  const actor = useActor()
  const toast = useToast()
  const who = useWho()(author)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState(false)
  const item = useRef<HTMLLIElement>(null)
  const mentioned = mentionedIn(comment.mentions).flatMap((one): Person[] => {
    const name = nameOf(one)
    return name ? [{ id: one, name }] : []
  })
  const mine = author === me
  const stop = () => {
    setEditing(false)
    requestAnimationFrame(() => item.current?.querySelector<HTMLElement>('[data-edit]')?.focus())
  }
  if (deletedAt !== null) {
    return (
      <li>
        <AssigneeMark person={who} />
        <p className="none talk-deleted">
          {who.name}: comment deleted <time dateTime={at ?? undefined}>{timeOf(at, now)}</time>
        </p>
      </li>
    )
  }
  return (
    <li ref={item}>
      <AssigneeMark person={who} />
      <div className="talk-head">
        <b className="ui-trunc">{who.name}</b>
        <time dateTime={at ?? undefined}>{timeOf(at, now)}</time>
        {editedAt && <span className="faint">edited</span>}
        {at === null && <PendingMark />}
        {!closed && !editing && (
          <span className="talk-actions">
            {mine && <IconButton icon="pencil" label="Edit comment" data-edit="" onClick={() => setEditing(true)} />}
            {canDeleteComment(rights, author) && (
              <IconButton icon="bin" label="Delete comment" onClick={() => setAsking(true)} />
            )}
          </span>
        )}
      </div>
      {editing && !closed ? (
        <EditComment
          body={body}
          mentioned={mentioned}
          onSave={(next, mentions) => editComment(actor, { id, body: next, mentions })}
          onDone={stop}
        />
      ) : (
        <Prose lines={fromText(body, mentioned)} me={me} nameOf={nameOf} />
      )}
      {asking && (
        <Ask
          title="Delete this comment?"
          keep="Keep it"
          action="Delete comment"
          onClose={() => setAsking(false)}
          onAgree={async () => {
            const outcome = await deleteComment(actor, { id })
            if (!outcome.ok) return outcome.message
            toast('Comment deleted')
          }}
        >
          <p>Its text is removed for everybody. This cannot be undone.</p>
        </Ask>
      )}
    </li>
  )
}

function EditComment({
  body,
  mentioned,
  onSave,
  onDone,
}: {
  body: string
  mentioned: Person[]
  onSave: Save
  onDone: () => void
}) {
  const [doc] = useState(() => docOf(fromText(body, mentioned)))
  return (
    <WriteBox
      doc={doc}
      label="Edit comment"
      onSave={onSave}
      onSaved={onDone}
      onCancel={onDone}
      autoFocus
      buttons={
        <>
          <Button variant="quiet" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </>
      }
    />
  )
}

/** What was written and not sent, by person and task, until the app closes. */
const drafts = new Map<string, Y.Doc>()

/** At the bottom of the panel. What is typed stays when another task is opened. */
export function Composer({ onSent }: { onSent: () => void }) {
  const { task, me } = useOpenTask()
  const actor = useActor()
  const key = `${me} ${task.id}`
  const [{ doc, sent }, setDraft] = useState(() => ({ doc: drafts.get(key) ?? new Y.Doc(), sent: 0 }))
  const box = useRef<EditorHandle>(null)
  useEffect(() => {
    drafts.set(key, doc)
    return () => {
      if (!hasText(doc)) drafts.delete(key)
    }
  }, [key, doc])
  return (
    <WriteBox
      key={sent}
      ref={box}
      doc={doc}
      autoFocus={sent > 0} // on to the next comment
      label="Comment"
      placeholder="Comment, or @ to mention somebody"
      onSave={(body, mentions) => addComment(actor, { taskId: task.id, body, mentions })}
      onSaved={() => {
        setDraft({ doc: new Y.Doc(), sent: sent + 1 })
        announce('Comment added')
        onSent()
      }}
      buttons={
        <>
          <IconButton
            icon="at"
            label="Mention somebody"
            onMouseDown={(e) => e.preventDefault()} // the cursor stays in the text
            onClick={() => box.current?.mention()}
          />
          <IconButton icon="send" label="Send" tip={isMac ? 'Send (⌘↩)' : 'Send (Ctrl+Enter)'} type="submit" />
        </>
      }
    />
  )
}
const isMac = /Mac|iP(hone|ad)/.test(navigator.platform)

const hasText = (doc: Y.Doc) => linesOf(doc).some((line) => lineText(line).trim() !== '')

type Save = (body: string, mentions: string[]) => Promise<Outcome>
type WriteBoxProps = {
  ref?: React.RefObject<EditorHandle | null>
  doc: Y.Doc
  label: string
  placeholder?: string
  onSave: Save
  onSaved: () => void
  /** For the second Escape. The first one only leaves the text. */
  onCancel?: () => void
  autoFocus?: boolean
  buttons: ReactNode
}

/** The editor of descriptions for a short text that one person writes. */
function WriteBox({ ref, doc, label, placeholder, onSave, onSaved, onCancel, autoFocus, buttons }: WriteBoxProps) {
  const { mentionable } = useOpenTask()
  const own = useRef<EditorHandle>(null)
  const box = ref ?? own
  const [filled, setFilled] = useState(() => hasText(doc))
  const [problem, setProblem] = useState<string | null>(null)
  const saving = useRef(false)
  useEffect(() => {
    const update = () => {
      setFilled(hasText(doc))
      setProblem(null)
    }
    doc.on('update', update)
    return () => doc.off('update', update)
  }, [doc])
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (ready && autoFocus) box.current?.focus()
  }, [ready, autoFocus, box])

  async function save() {
    if (saving.current) return
    const lines = linesOf(doc)
    while (lines.length && !lineText(lines.at(-1)!).trim()) lines.pop()
    while (lines.length && !lineText(lines[0]!).trim()) lines.shift()
    if (lines.length === 0) return box.current?.focus()
    saving.current = true
    const outcome = await onSave(toText(lines), mentionedInLines(lines))
    saving.current = false
    if (outcome.ok) onSaved()
    else setProblem(outcome.message)
  }
  return (
    <form
      className="write"
      noValidate
      data-unsaved={filled}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !onCancel) return
        e.preventDefault()
        onCancel()
      }}
    >
      {problem && (
        <p className="ui-error" role="alert">
          {problem}
        </p>
      )}
      <div className="composer">
        <DescriptionEditor
          ref={box}
          doc={doc}
          onBinding={() => setReady(true)}
          label={label}
          people={mentionable}
          editable
          toolbar={false}
          placeholder={placeholder}
        />
        <div className="composer-buttons">{buttons}</div>
      </div>
    </form>
  )
}

function Events() {
  const { task, now, today } = useOpenTask()
  const whoIs = useWho()
  const events = useRows<EventRow>(EVENTS, [task.id])
  if (!events) return null
  return (
    <ol className="talk events">
      <li>
        <AssigneeMark person={whoIs(task.createdById)} />
        <p>
          <b>{whoIs(task.createdById).name}</b> created this task{' '}
          <time dateTime={task.createdAt ?? undefined}>{timeOf(task.createdAt, now)}</time>
        </p>
      </li>
      {events.map(({ id, actor, field, was, becomes, at }) => {
        const { did, from, to } = eventWords(field, was, becomes, today)
        return (
          <li key={id}>
            <AssigneeMark person={whoIs(actor)} />
            <p>
              <b>{whoIs(actor).name}</b> {did}
              {from !== undefined && (
                <>
                  {' '}
                  from {from} to <b>{to}</b>
                </>
              )}{' '}
              <time dateTime={at}>{timeOf(at, now)}</time>
            </p>
          </li>
        )
      })}
    </ol>
  )
}
