import { MAX_FILE_BYTES } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase, Transaction } from '@powersync/common'
import { ApiError, asSignedIn, isUnreachable, reached } from './api'
import { browserBlobs, type BlobStore } from './blobs'
import { browserLock, type Lock } from './browser'
import { FILE_WAITS, writeChanges } from './queue'
import { SignInNeededError, type Session } from './session'

/** `pending`: only on this device. `failed`: the same, and it is not tried again by itself. */
export type FileState = 'pending' | 'ready' | 'failed'

/** The file was not added. `message` is for the person. */
export class FileError extends Error {}

/** From the row in `tasks`. */
export type TaskOfFile = { id: string; org_id: string; project_id: string }
/** From the row in `attachments`. */
export type Attachment = { id: string; path: string; size: number; mime_type: string }

export type FilesDeps = {
  db: CommonPowerSyncDatabase
  userId: string
  supabaseUrl: string
  publishableKey: string
  session: Session
  blobs?: BlobStore
  fetch?: typeof fetch
  lock?: Lock
  /** How long to wait after so many failures in a row. */
  waitMs?: (failures: number) => number
}

export type Files = {
  /** Keeps the file on this device and attaches it. It uploads when it can. */
  add(task: TaskOfFile, file: File): Promise<void>
  /** From this device, or downloaded and then kept on it. */
  open(attachment: Attachment): Promise<Blob>
  state(id: string): FileState
  /** Called when any state may have changed. */
  subscribe(listener: () => void): () => void
  /** After `failed`. It gets a new id if its row is gone. */
  retry(id: string): Promise<void>
  /** Takes the file off the task and off this device, uploaded or not. */
  discard(id: string): Promise<void>
  networkChanged(): void
  /** Keeps everything. */
  stop(): void
}

const BUCKET = 'task-files'
const NETWORK_CHANGED = 'network changed'

/** Held while contents and the rows about them change. */
export const storeLock = (userId: string) => `files-${userId}`

/** A large file on a slow line. */
const TIMEOUT_MS = 30 * 60_000
const FIRST_WAIT_MS = 2_000
const LONGEST_WAIT_MS = 60_000

const ROW = ['org_id', 'project_id', 'task_id', 'name', 'size', 'mime_type', 'path'] as const
type PendingFile = Record<Exclude<(typeof ROW)[number], 'size'>, string> & { id: string; size: number }

/**
 * Files of tasks. The row in `attachments` syncs like all others. The content is kept in a
 * BlobStore and sent to Supabase Storage once the server has the row, which it asks for.
 * `pending_files` says which contents are not uploaded, so it holds for all tabs, and a
 * sign-out counts them.
 */
export function createFiles(deps: FilesDeps): Files {
  const { db, userId, session } = deps
  const { blobs = browserBlobs(userId), lock = browserLock } = deps
  const { waitMs = (n) => Math.min(FIRST_WAIT_MS * 2 ** n, LONGEST_WAIT_MS) } = deps
  const listeners = new Set<() => void>()
  const loading = new Map<string, Promise<Blob>>()
  let states = new Map<string, FileState>()
  let latest = 0
  let stopped = false
  let uploading: { id: string; abort: AbortController } | null = null
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Changes to the store and to what it is for go together, also between tabs. */
  const withStore = <T>(fn: () => Promise<T>) => lock(storeLock(userId), fn)

  async function refresh() {
    const turn = (latest += 1)
    const rows = await db.getAll<{ id: string; error: string | null }>('select id, error from pending_files')
    if (stopped || turn !== latest) return
    states = new Map(rows.map(({ id, error }) => [id, error === null ? 'pending' : 'failed']))
    // Discarded, maybe in another tab.
    if (uploading && !states.has(uploading.id)) uploading.abort.abort()
    for (const listener of [...listeners]) listener()
  }

  /** Something changed in the database, here or in another tab. */
  const follow = async () => {
    try {
      await refresh()
      await removeUnused()
    } catch (error) {
      if (!stopped) console.error('Files could not be looked up:', error)
    }
  }

  /** Files whose rows left this device: removed, or in a project this person lost. */
  const removeUnused = () =>
    withStore(async () => {
      // Before the first sync the rows are only not here yet.
      if (stopped || !db.currentStatus.hasSynced) return
      const ids = await blobs.ids()
      if (ids.length === 0) return
      const used = await db.getAll<{ id: string }>(
        `select value as id from json_each(?)
          where value in (select id from attachments) or value in (select id from pending_files)`,
        [JSON.stringify(ids)],
      )
      const unused = ids.filter((id) => !used.some((row) => row.id === id))
      if (unused.length > 0) await blobs.delete(unused)
    })

  // Uploading ----------------------------------------------------------------------

  let running = false
  let again = false
  async function upload() {
    again = true
    if (running) return
    running = true
    try {
      while (again && !stopped && !timer && !session.signInNeeded) {
        again = false
        // One tab at a time, and what another one has sent is not waiting any more.
        if ((await waiting()).length > 0) await lock(`file-upload-${userId}`, sendAll)
      }
    } catch (error) {
      if (!stopped) console.error('Uploading files failed:', error)
    } finally {
      running = false
    }
  }

  const waiting = () =>
    db.getAll<PendingFile>(`select ${['id', ...ROW].join(', ')} from pending_files f
      where ${FILE_WAITS} order by created_at, id`)

  /** How often each file could not be sent since the app started. */
  const tries = new Map<string, number>()
  /** Those whose content could not be read the last time. */
  const unread = new Set<string>()

  async function sendAll() {
    let later = false
    let unreachable = 0
    // Those that did not go last time come last, so that none holds up the others.
    const files = (await waiting()).sort((a, b) => (tries.get(a.id) ?? 0) - (tries.get(b.id) ?? 0))
    for (const file of files) {
      if (stopped) return
      const result = await send(file)
      // `session` tells when they are back. `again`: from the start, with `upload`.
      if (result === 'signed_out' || result === 'again') return
      if (result === 'done') {
        tries.delete(file.id)
        failures = 0
      } else {
        tries.set(file.id, (tries.get(file.id) ?? 0) + 1)
        later = true
      }
      unreachable = result === 'unreachable' ? unreachable + 1 : 0
      // One can be too large for the line. After two there is no connection.
      if (unreachable === 2) break
    }
    if (stopped) return
    if (!later) {
      failures = 0
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      void upload()
    }, waitMs(failures))
    failures += 1
  }

  type Sent = 'done' | 'later' | 'unreachable' | 'signed_out' | 'again'
  async function send(file: PendingFile): Promise<Sent> {
    const { id } = file
    const abort = new AbortController()
    try {
      const blob = await readable(id)
      if (!blob) return 'done'
      if (stopped) return 'signed_out'
      uploading = { id, abort }
      const answer = await request('POST', `${BUCKET}/${file.path}`, abort.signal, blob, file.mime_type)
      // A Wi-Fi login page also answers 200. 409: the last answer did not arrive, and the file did.
      if (answer.code === 409 || (answer.code === 200 && answer.body?.Key)) {
        await writeChanges(db, (tx) => tx.execute('delete from pending_files where id = ?', [id]))
        return 'done'
      }
      const { code } = answer
      if (code < 400 || code >= 500 || code === 408 || code === 429 || !answer.body) return 'later'
      await fail(id, REFUSALS[code] ?? 'The server did not accept it.')
      return 'done'
    } catch (error) {
      if (abort.signal.aborted) return abort.signal.reason === NETWORK_CHANGED ? 'again' : 'done'
      if (stopped || error instanceof SignInNeededError) return 'signed_out'
      if (isUnreachable(error)) return 'unreachable'
      console.error('A file could not be uploaded:', error)
      return 'later'
    } finally {
      uploading = null
    }
  }

  /** The content to send. Null when there is none, and the file has failed. */
  async function readable(id: string): Promise<Blob | null> {
    try {
      const blob = await blobs.get(id)
      if (!blob) {
        await fail(id, 'It is no longer on this device.')
        return null
      }
      // It can be listed and its data be gone. A request would only say that it broke.
      await blob.slice(0, 1).arrayBuffer()
      unread.delete(id)
      return blob
    } catch (error) {
      // The browser may only have closed the store for a moment.
      if (stopped || !unread.has(id)) {
        unread.add(id)
        throw error
      }
      unread.delete(id) // `retry` starts anew
      console.error('A file could not be read:', error)
      await fail(id, 'It can no longer be read on this device.')
      return null
    }
  }

  const fail = (id: string, reason: string) =>
    writeChanges(db, (tx) => tx.execute('update pending_files set error = ? where id = ?', [reason, id]))

  async function request(method: 'GET' | 'POST', path: string, signal: AbortSignal | null, body?: Blob, type?: string) {
    const { supabaseUrl, publishableKey, fetch: ask = (...args) => fetch(...args) } = deps
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    // `asSignedIn` is for whoever is signed in, and that can be somebody else by now.
    if (session.account?.userId !== userId) throw new SignInNeededError()
    const res = await asSignedIn(session, async (token) => {
      const res = await reached(
        ask(`${supabaseUrl}/storage/v1/object/${path}`, {
          method,
          headers: {
            apikey: publishableKey,
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-type': type || 'application/octet-stream' } : {}),
          },
          body: body ?? null,
          cache: 'no-store',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        }),
      )
      if (res.ok) return res
      const { code, body: answer } = await answerOf(res)
      // Storage says 403 for a token it does not take, too.
      const token403 = code === 403 && answer?.error === 'Unauthorized' && !isPolicy(answer.message)
      return token403 ? new Response(null, { status: 401 }) : res
    })
    // The body of a file is for whoever asked.
    return { res, ...(method === 'GET' && res.ok ? { code: res.status, body: null } : await answerOf(res)) }
  }

  // Rows ---------------------------------------------------------------------------

  async function attach(tx: Transaction, file: PendingFile) {
    const me = await tx.getOptional<{ id: string }>(
      "select id from memberships where org_id = ? and user_id = ? and status = 'active'",
      [file.org_id, userId],
    )
    if (!me) throw new FileError('You are not allowed to add files here.')
    await tx.execute(
      `insert into attachments (id, uploader_membership_id, ${ROW.join(', ')})
        values (?, ?, ${ROW.map(() => '?').join(', ')})`,
      [file.id, me.id, ...ROW.map((name) => file[name])],
    )
  }

  async function add(task: TaskOfFile, file: File) {
    if (file.size > MAX_FILE_BYTES) throw new FileError('Files can have at most 50 MB.')
    await withStore(() =>
      keepAndAttach(file, {
        org_id: task.org_id,
        project_id: task.project_id,
        task_id: task.id,
        name: safeName(file.name),
        size: file.size,
        mime_type: /^[\w.+-]+\/[\w.+-]+$/.test(file.type) && file.type.length <= 255 ? file.type : '',
      }),
    )
    await refresh()
  }

  /** Under a new id. Both or neither, with whatever `also` writes. */
  async function keepAndAttach(
    content: Blob,
    about: Omit<PendingFile, 'id' | 'path'>,
    also: (tx: Transaction) => Promise<unknown> = async () => {},
  ) {
    const id = crypto.randomUUID()
    const row = { ...about, id, path: [about.org_id, about.project_id, about.task_id, id].join('/') }
    try {
      await blobs.put(id, content)
    } catch (error) {
      console.error('A file could not be kept:', error)
      // Also a folder, or a file that was deleted meanwhile.
      throw new FileError('This file could not be read, or there is no space for it on this device.')
    }
    try {
      await writeChanges(db, async (tx) => {
        await attach(tx, row)
        await tx.execute(
          `insert into pending_files (id, created_at, ${ROW.join(', ')})
            values (?, ?, ${ROW.map(() => '?').join(', ')})`,
          [id, new Date().toISOString(), ...ROW.map((name) => row[name])],
        )
        await also(tx)
      })
    } catch (error) {
      await blobs.delete([id]).catch(() => {})
      throw error
    }
  }

  async function retry(id: string) {
    await withStore(async () => {
      const file = await db.getOptional<PendingFile>('select * from pending_files where id = ?', [id])
      if (!file) return
      if (await db.getOptional('select id from attachments where id = ?', [id])) {
        await writeChanges(db, (tx) =>
          tx.execute('update pending_files set error = null, dismissed_at = null where id = ?', [id]),
        )
        return
      }
      // The server refused the row, or somebody removed it. It takes no removed id again.
      const content = await blobs.get(id)
      if (!content) throw new FileError('This file is no longer on this device.')
      const { org_id, project_id, task_id, name, size, mime_type } = file
      const about = { org_id, project_id, task_id, name, size, mime_type }
      await keepAndAttach(content, about, (tx) => tx.execute('delete from pending_files where id = ?', [id]))
      await blobs.delete([id]).catch(() => {})
    })
    await refresh()
    hurry()
  }

  async function discard(id: string) {
    await withStore(async () => {
      await writeChanges(db, async (tx) => {
        await tx.execute('delete from pending_files where id = ?', [id])
        await tx.execute('delete from attachments where id = ?', [id])
      })
      // What stays is not used any more, and removeUnused tries again.
      await blobs.delete([id]).catch(() => {})
    })
    await refresh()
  }

  // Opening ------------------------------------------------------------------------

  async function open(attachment: Attachment): Promise<Blob> {
    const { id } = attachment
    const kept = await blobs.get(id).catch(() => null)
    const content = kept ?? (await (loading.get(id) ?? load(attachment)))
    return content.slice(0, content.size, safeType(attachment.mime_type))
  }

  function load({ id, path, size }: Attachment): Promise<Blob> {
    const work = (async () => {
      const { res, code } = await request('GET', `authenticated/${BUCKET}/${path}`, null)
      if (code === 404) throw new ApiError(404, 'no_file', 'This file is not uploaded yet, or it was removed.')
      if (!res.ok) throw new ApiError(code, 'file_failed', 'This file could not be opened. Try again.')
      const blob = await reached(res.blob())
      // Cut off, or the page of a Wi-Fi login.
      if (blob.size !== size) {
        throw new ApiError(502, 'file_incomplete', 'This file did not arrive complete. Try again.')
      }
      await keep(id, blob).catch((error: unknown) => console.warn('A file is not kept for offline use:', error))
      return blob
    })().finally(() => loading.delete(id))
    loading.set(id, work)
    return work
  }

  const keep = (id: string, blob: Blob) =>
    withStore(async () => {
      // Signed out, removed, or no longer theirs to see.
      if (stopped || !(await db.getOptional('select id from attachments where id = ?', [id]))) return
      await blobs.put(id, blob)
    })

  // Starting and stopping ------------------------------------------------------------

  function networkChanged() {
    // A request from before can hang until its timeout.
    uploading?.abort.abort(NETWORK_CHANGED)
    hurry()
  }

  /** Without the rest of the waiting time. */
  function hurry() {
    clearTimeout(timer)
    timer = undefined
    failures = 0
    void upload()
  }

  const stops = [
    db.onChange(
      { onChange: () => (void upload(), follow()) },
      { tables: ['ps_crud', 'attachments', 'pending_files'] },
    ),
    session.subscribe(() => void upload()),
  ]

  async function start() {
    // Dismissed the last time the app was open, when it could still be undone.
    const dismissed = await db.getAll<{ id: string }>('select id from pending_files where dismissed_at is not null')
    for (const { id } of dismissed) await discard(id)
    await follow()
    await upload()
  }
  void start().catch((error: unknown) => {
    if (!stopped) console.error('Files could not be looked up:', error)
  })

  return {
    add,
    open,
    state: (id) => states.get(id) ?? 'ready',
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    retry,
    discard,
    networkChanged,
    stop() {
      stopped = true
      clearTimeout(timer)
      uploading?.abort.abort()
      for (const stop of stops) stop()
    },
  }
}

const REFUSALS: Record<number, string> = {
  403: 'The task does not take it. It may be deleted, its project archived, or you are no longer on the project.',
  413: 'It is larger than the server takes.',
}

const isPolicy = (message: unknown) => String(message).includes('row-level security')

type StorageAnswer = { statusCode?: string; error?: string; message?: string; Key?: string }

/** Storage answers most errors with status 400 and the real one in the body. */
async function answerOf(res: Response): Promise<{ code: number; body: StorageAnswer | null }> {
  const body = (await res.clone().json().catch(() => null)) as StorageAnswer | null
  return { code: (!res.ok && Number(body?.statusCode)) || res.status, body }
}

/**
 * A page or a drawing from somebody else could run script as this app when it is opened from
 * a blob: address. Those are only for saving.
 */
const safeType = (type: string) =>
  /^(image\/(png|jpeg|gif|webp|avif)|(audio|video)\/[\w.+-]+|application\/pdf|text\/plain)$/.test(type)
    ? type
    : 'application/octet-stream'

/**
 * For showing a name and for saving under it. Names come from other people, and the server
 * takes them as they are: no folders, no control characters, and no marks that turn the
 * reading direction, so that "exe.pdf" cannot be a program.
 */
export const safeName = (name: string) =>
  [...name.replace(/[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, '').replace(/[/\\:]/g, '_')]
    .slice(0, 255)
    .join('')
    .trim() || 'File'
