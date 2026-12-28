import { canAttachFile, canRemoveAttachment, MAX_FILE_BYTES } from '@graphbrain/domain'
import { Button, Icon, IconButton, useToast } from '@graphbrain/ui'
import { useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useDataClient } from '../../data/client'
import { safeName, type Files as FileStore, type TaskOfFile } from '../../data/files'
import { useCompany } from '../../lib/company'
import { useOffline } from '../../lib/online'
import { problemText } from '../../lib/problem'
import { useProject } from '../../lib/projects'
import { useRows } from '../../lib/rows'
import { Ask } from './Ask'
import { useOpenTask } from './context'
import { sizeText, typeOf } from './words'

type FileRow = {
  id: string
  name: string
  size: number
  mime_type: string
  path: string
  /** Null for one whose row the server refused: only the content is left, on this device. */
  uploader: string | null
  /** Why it was not uploaded. */
  error: string | null
}
const FILES = `select * from (select a.id, a.name, a.size, a.mime_type, a.path, a.uploader_membership_id as uploader, f.error, a.created_at as at
    from attachments a left join pending_files f on f.id = a.id where a.task_id = ?
  union all
  select id, name, size, mime_type, path, null, error, created_at from pending_files
    where task_id = ? and dismissed_at is null and id not in (select id from attachments)
  ) order by at is null, at, id`

const SIGNED_OUT = 'Sign in again to use files.'
// It refuses every download, see apps/desktop/src/main.ts.
const IN_MAC_APP = 'The Mac app cannot save files yet. Open this task in the web app for that.'
const noStore = () => () => {}

/** Adds files to a task and says what did not work. */
export function useAddFiles() {
  const { files } = useDataClient()
  const { task, closed } = useOpenTask()
  const { rights } = useProject()
  const { id: org_id } = useCompany()
  const toast = useToast()
  const offline = useOffline()
  const why = closed ?? (files === null ? SIGNED_OUT : canAttachFile(rights) ? undefined : 'You are not on this project.')
  async function add(chosen: readonly File[]) {
    if (why || !files) return toast(why ?? SIGNED_OUT)
    const about: TaskOfFile = { id: task.id, org_id, project_id: task.projectId }
    const problems: string[] = []
    for (const file of chosen) {
      try {
        await files.add(about, file)
      } catch (error) {
        problems.push(`${safeName(file.name)}: ${problemText(error)}`)
      }
    }
    if (problems.length) toast(problems.join(' '))
    else if (chosen.length) toast(offline ? "Kept on this device. It uploads when you're back online." : chosen.length > 1 ? 'Files attached' : 'File attached')
  }
  return { add, why }
}

export function Files() {
  const { files } = useDataClient()
  const { task } = useOpenTask()
  const { add, why } = useAddFiles()
  const rows = useRows<FileRow>(FILES, [task.id, task.id])
  const input = useRef<HTMLInputElement>(null)
  return (
    <section className="section" aria-labelledby="task-files">
      <div className="section-head">
        <h3 id="task-files">Files</h3>
        {rows && rows.length > 0 && <span className="faint">{rows.length}</span>}
        <IconButton
          icon="plus"
          label="Attach a file"
          tip={`Attach a file, up to ${MAX_FILE_BYTES / 1024 / 1024} MB`}
          unavailable={why}
          onClick={() => input.current?.click()}
        />
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label="Files to attach"
          onChange={(e) => {
            void add([...(e.target.files ?? [])])
            e.target.value = '' // the same file again is a change, too
          }}
        />
      </div>
      {rows?.length === 0 && <p className="none">{why ? 'No files' : 'Drop files here, or use the plus.'}</p>}
      {rows && rows.length > 0 && (
        <ul className="files">
          {rows.map((file) => (
            <Row key={file.id} file={file} files={files} />
          ))}
        </ul>
      )}
    </section>
  )
}

function Row({ file, files }: { file: FileRow; files: FileStore | null }) {
  const { nameOf, me, closed } = useOpenTask()
  const { rights } = useProject()
  const toast = useToast()
  const offline = useOffline()
  const state = useSyncExternalStore(files?.subscribe ?? noStore, () => files?.state(file.id) ?? 'ready')
  const [opening, setOpening] = useState(false)
  const [asking, setAsking] = useState(false)
  // Names come from other people.
  const name = useMemo(() => safeName(file.name), [file.name])
  const refused = file.uploader === null
  const by = file.uploader === me ? 'you' : ((file.uploader && nameOf(file.uploader)) ?? 'somebody')
  const failed = refused || state === 'failed'
  const problem = failed ? `Not uploaded. ${file.error ?? 'The task did not take it.'}` : null
  const detail = state === 'pending' ? (offline ? "uploads when you're back online" : 'uploading') : `added by ${by}`

  async function save() {
    if (!files) return
    setOpening(true)
    try {
      const url = URL.createObjectURL(await files.open(file))
      const link = document.createElement('a')
      Object.assign(link, { href: url, download: name })
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      toast(problemText(error))
    } finally {
      setOpening(false)
    }
  }
  const mayRemove = refused || canRemoveAttachment(rights, file.uploader!)
  const whyNotRemove = !files
    ? SIGNED_OUT
    : refused
      ? undefined
      : (closed ?? (mayRemove ? undefined : `Only ${nameOf(file.uploader!) ?? 'whoever added it'} or a project manager can remove this file.`))
  return (
    <li>
      <span className="file-type" aria-hidden="true">
        {typeOf(name)}
      </span>
      <span className="file-name">
        <span className="ui-trunc" title={name}>
          {name}
        </span>
        {problem ? (
          <small className="bad" role="status">
            {problem}
          </small>
        ) : (
          <small>
            {sizeText(file.size)}, {detail}
          </small>
        )}
      </span>
      {state === 'pending' && !failed && (
        <span className="pending-mark" title="Kept on this device, not uploaded yet">
          <Icon name="upload" />
          <span className="ui-sr">Not uploaded yet</span>
        </span>
      )}
      {failed && files && !closed && (
        <Button
          variant="quiet"
          aria-label={`Upload ${name} again`}
          onClick={() => void files.retry(file.id).catch((error: unknown) => toast(problemText(error)))}
        >
          Try again
        </Button>
      )}
      <IconButton
        icon="download"
        label={`Download ${name}`}
        tip="Download"
        busy={opening}
        unavailable={!files ? SIGNED_OUT : window.desktop ? IN_MAC_APP : undefined}
        onClick={() => void save()}
      />
      <IconButton icon="x" label={`Remove ${name}`} tip="Remove" unavailable={whyNotRemove} onClick={() => setAsking(true)} />
      {asking && (
        <Ask
          title="Remove this file?"
          keep="Keep it"
          action="Remove file"
          onClose={() => setAsking(false)}
          onAgree={() =>
            files!.discard(file.id).then(
              () => toast('File removed'),
              (error: unknown) => problemText(error),
            )
          }
        >
          <p>{name} is removed for everybody. This cannot be undone.</p>
        </Ask>
      )}
    </li>
  )
}
