import { Button, Dialog, EmptyState, IconButton, useToast } from '@graphbrain/ui'
import { useEffect, useMemo, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { ApiError } from '../../data/api'
import { useDataClient } from '../../data/client'
import { loadVersion, purgeHistory, type History, type LostText, type Version } from '../../data/history'
import { linesOf, markGone, type WrittenLine } from '../../editor/written'
import { useCompany } from '../../lib/company'
import { dayOf } from '../../lib/days'
import { useOffline } from '../../lib/online'
import { problemText } from '../../lib/problem'
import { AssigneeMark } from '../project/TaskMarks'
import { Ask } from './Ask'
import { useOpenTask } from './context'
import { copyLines, copyPlain } from './copyText'
import { Prose } from './Prose'
import type { HistoryState } from './useHistory'
import { timeOf } from './words'

export type HistoryTab = 'versions' | 'missing'
type Props = {
  state: HistoryState
  /** The description as it is now. */
  doc: Y.Doc
  tab: HistoryTab
  onTab: (tab: HistoryTab) => void
  onClose: () => void
}

const OFFLINE = "You're offline. Earlier versions are on the server, so they need a connection."

/** Earlier versions of the description, only to read, and text that disappeared although nobody deleted it. */
export function HistoryDialog({ state, doc, tab, onTab, onClose }: Props) {
  const { task, name } = useOpenTask()
  const { api } = useDataClient()
  const { id: orgId, role } = useCompany()
  const offline = useOffline()
  const toast = useToast()
  const [asking, setAsking] = useState(false)
  const { history, problem, loading, reload } = state
  // Somebody may have written since the panel asked.
  useEffect(() => void reload(), [reload])
  const missing = history?.lostText.length ?? 0
  const title = `Description of ${name}`
  return (
    <Dialog
      open
      title={title}
      className="versions"
      onClose={onClose}
      header={
        <div className="ui-dialog-head">
          <h2 className="ui-trunc">{title}</h2>
          {missing > 0 && (
            <div className="tabs" role="group" aria-label="Show">
              <button type="button" className="tab" aria-pressed={tab === 'versions'} onClick={() => onTab('versions')}>
                Earlier versions
              </button>
              <button type="button" className="tab" aria-pressed={tab === 'missing'} onClick={() => onTab('missing')}>
                Missing text <i>{missing}</i>
              </button>
            </div>
          )}
          <IconButton icon="x" label="Close" tip="Close (Esc)" onClick={onClose} />
        </div>
      }
    >
      {!history ? (
        <EmptyState
          title={problem ? 'The versions could not be loaded' : 'Getting the versions…'}
          action={problem && <Button onClick={() => void reload()}>Try again</Button>}
        >
          {problem}
        </EmptyState>
      ) : tab === 'missing' && missing > 0 ? (
        <Missing texts={history.lostText} />
      ) : history.versions.length === 0 ? (
        <EmptyState title="No earlier versions yet">A version is saved after an hour, or sooner when a lot is written.</EmptyState>
      ) : (
        <Versions key={task.id} history={history} doc={doc} reload={reload} />
      )}
      <div className="versions-foot">
        <span role="status">
          {offline
            ? OFFLINE
            : history && problem
              ? problem
              : 'Earlier versions and deleted text are kept for 90 days.'}
        </span>
        {role === 'admin' && history && (history.versions.length > 0 || missing > 0) && (
          <Button variant="quiet" busy={loading} unavailable={offline ? OFFLINE : undefined} onClick={() => setAsking(true)}>
            Purge history…
          </Button>
        )}
      </div>
      {asking && (
        <Ask
          title="Purge this description's history?"
          keep="Keep history"
          action="Purge history"
          onClose={() => setAsking(false)}
          onAgree={async () => {
            try {
              await purgeHistory(api, { orgId, taskId: task.id })
            } catch (error) {
              return problemText(error)
            }
            toast('History purged')
            onTab('versions')
            await reload()
          }}
        >
          <p>
            All earlier versions and deleted text of {name} are removed for good, for everyone. The current description stays.
          </p>
        </Ask>
      )}
    </Dialog>
  )
}

const NOW = 'now'
type Loaded = { lines: WrittenLine[] } | { problem: string }

function Versions({ history: { versions }, doc, reload }: { history: History; doc: Y.Doc; reload: HistoryState['reload'] }) {
  const { task, me, nameOf, directory, now } = useOpenTask()
  const { api } = useDataClient()
  const { id: orgId } = useCompany()
  const toast = useToast()
  const [chosen, setChosen] = useState(versions[0]!.id)
  const [texts, setTexts] = useState<ReadonlyMap<string, Loaded>>(new Map())
  const [removed, setRemoved] = useState(false)
  const list = useRef<HTMLElement>(null)
  const today = useLines(doc)

  const id = chosen === NOW || versions.some((one) => one.id === chosen) ? chosen : versions[0]!.id
  const version = versions.find((one) => one.id === id)
  const text = texts.get(id)
  const wanted = id !== NOW && !text
  useEffect(() => {
    if (!wanted) return
    let gone = false
    const keep = (loaded: Loaded) => gone || setTexts((old) => new Map(old).set(id, loaded))
    loadVersion(api, { orgId, taskId: task.id, versionId: id }).then(
      (one) => keep({ lines: linesOf(one.doc) }),
      async (error: unknown) => {
        if (gone) return
        if (!(error instanceof ApiError && error.status === 404)) return keep({ problem: problemText(error) })
        const still = (await reload())?.versions.some((one) => one.id === id)
        if (still) keep({ problem: problemText(error) })
        else setRemoved(true)
      },
    )
    return () => {
      gone = true
    }
  }, [wanted, api, orgId, task.id, id, reload])

  const old = text && 'lines' in text ? text.lines : null
  const lines = useMemo(() => (id === NOW ? today : old && markGone(old, today)), [id, today, old])
  const marked = id !== NOW && lines?.some(({ parts }) => parts.some(({ gone }) => gone))
  const names = ({ authorMembershipIds: ids }: Version) => ids.map((one) => (one === me ? 'You' : (nameOf(one) ?? 'Somebody not shown to you')))

  function choose(next: string) {
    setRemoved(false)
    setChosen(next)
    // Another try for one that did not load.
    if ('problem' in (texts.get(next) ?? {})) setTexts((was) => new Map([...was].filter(([key]) => key !== next)))
  }
  function onKeyDown(e: React.KeyboardEvent) {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!by) return
    e.preventDefault()
    const buttons = [...list.current!.querySelectorAll('button')]
    const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + by]
    next?.focus()
  }
  let day = ''
  return (
    <div className="versions-body">
      <nav ref={list} className="versions-list" aria-label="Versions" onKeyDown={onKeyDown}>
        <button type="button" className="version" aria-current={id === NOW} onClick={() => choose(NOW)}>
          <span>
            <b>Now</b>
            <small>As it is in the task</small>
          </span>
        </button>
        {versions.map((one) => {
          const its = dayOf(one.at, now)
          const first = its !== day
          day = its
          const who = names(one)
          return (
            <div key={one.id}>
              {first && <h3>{its}</h3>}
              <button type="button" className="version" aria-current={one.id === id} onClick={() => choose(one.id)}>
                <span>
                  <b>{hourOf(one.at)}</b>
                  <small className="ui-trunc">{shortly(who)}</small>
                </span>
                <span className="stack" aria-hidden="true">
                  {one.authorMembershipIds.slice(0, 3).map((author) => (
                    <AssigneeMark key={author} person={directory.person.get(author) ?? { name: '?', photo: null }} />
                  ))}
                </span>
              </button>
            </div>
          )
        })}
        {task.createdAt && <p className="versions-end">The task was created on {dayOf(task.createdAt, now)}.</p>}
      </nav>
      <div className="versions-text" role="region" tabIndex={0} aria-label="Text of this version" aria-busy={wanted}>
        <div className="versions-lead">
          <p>
            {removed && 'That version was removed in the meantime. '}
            {!version ? (
              <b>The description as it is now.</b>
            ) : (
              <>
                <b>
                  {dayOf(version.at, now)}, {hourOf(version.at)}.
                </b>{' '}
                {version.authorMembershipIds.length > 0 && `Edited by ${names(version).join(', ').replace(/^You/, 'you')}. `}
                {marked && (
                  <>
                    <del>Marked text</del> is no longer in the description.
                  </>
                )}
              </>
            )}
          </p>
          {lines && (
            <Button
              icon="copy"
              onClick={() =>
                void copyLines(lines).then((done) => toast(done ? 'Text copied' : 'Copying is not allowed in this browser'))
              }
            >
              Copy text
            </Button>
          )}
        </div>
        {lines ? (
          lines.some(({ parts }) => parts.length) ? <Prose lines={lines} me={me} nameOf={nameOf} /> : <p className="none">There was no text.</p>
        ) : text && 'problem' in text ? (
          <div role="alert">
            <p>{text.problem}</p>
            <Button onClick={() => choose(id)}>Try again</Button>
          </div>
        ) : (
          <p className="none versions-wait">Getting this version…</p>
        )}
      </div>
    </div>
  )
}

const clock = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' })
const hourOf = (at: string) => clock.format(new Date(at)).replace(/\s/g, ' ')
const shortly = (names: string[]) => {
  const first = names.map((name) => (name.startsWith('Somebody') ? 'Somebody' : name.split(' ')[0]))
  return first.length > 2 ? `${first[0]} and ${first.length - 1} others` : first.join(' and ')
}

/** The lines of a document that others go on writing in. */
function useLines(doc: Y.Doc): WrittenLine[] {
  const [read, setRead] = useState(() => ({ doc, lines: linesOf(doc) }))
  useEffect(() => {
    const update = () => setRead({ doc, lines: linesOf(doc) })
    update()
    doc.on('update', update)
    return () => doc.off('update', update)
  }, [doc])
  return read.lines
}

function Missing({ texts }: { texts: readonly LostText[] }) {
  const { nameOf, now } = useOpenTask()
  const toast = useToast()
  return (
    <div className="missing" role="region" tabIndex={0} aria-label="Missing text">
      <p>This text disappeared although nobody deleted it. Copy it back into the description if it is still needed.</p>
      <ul>
        {texts.map(({ id, at, authorMembershipId, text, line }) => (
          <li key={id}>
            <blockquote>{text}</blockquote>
            <small>
              Written by {(authorMembershipId && nameOf(authorMembershipId)) ?? 'somebody'}, {timeOf(at, now)}.
              {line && ` It was in or near “${line}”`}
            </small>
            <Button
              icon="copy"
              onClick={() =>
                void copyPlain(text).then((done) => toast(done ? 'Text copied' : 'Copying is not allowed in this browser'))
              }
            >
              Copy text
            </Button>
          </li>
        ))}
      </ul>
    </div>
  )
}
