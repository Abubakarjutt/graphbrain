import { MAX_FILE_BYTES } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { memoryLocks } from '../../test/backend'
import { memoryBlobs } from '../../test/blobs'
import { device } from '../../test/db'
import { dismissRefusal } from './actions'
import { ApiError, UnreachableError } from './api'
import { createFiles, FileError, safeName, type Files } from './files'
import { countUnsent, nextUpload } from './queue'
import { SignInNeededError, type Session } from './session'

const TASK = { id: 'task', org_id: 'org', project_id: 'project' }
const text = (content: string, name = 'notes.txt', type = 'text/plain') => new File([content], name, { type })

type Request = { method: string; url: string; token: string; type: string | null; body: string | null }
type Answer = 'offline' | { status: number; body?: unknown }

const open: Files[] = []
afterEach(() => open.splice(0).forEach((files) => files.stop()))

const storageError = (status: number, error: string, message = 'No.') => ({
  ...{ status: 400, body: { statusCode: String(status), error, message } },
})
const POLICY = storageError(403, 'Unauthorized', 'new row violates row-level security policy')

/** One device that has synced, with a member of the company, and Supabase Storage. */
async function setup() {
  const db = (await device()).open()
  await db.init()
  await db.execute(`insert into memberships (id, org_id, user_id, role, status)
    values ('me', 'org', 'ann', 'member', 'active')`)
  await emptyQueue(db)
  const synced = { value: true }
  Object.defineProperty(db, 'currentStatus', { configurable: true, get: () => ({ hasSynced: synced.value }) })

  const requests: Request[] = []
  const server = {
    /** What the bucket holds, by path. */
    stored: new Map<string, string>(),
    answer: null as ((request: Request) => Answer | Promise<Answer> | null) | null,
  }
  const send = (async (url, init) => {
    const headers = new Headers(init!.headers)
    const request: Request = {
      method: init!.method!,
      url: String(url).replace('http://auth.test/storage/v1/object/', ''),
      token: headers.get('authorization')!.replace('Bearer ', ''),
      type: headers.get('content-type'),
      body: init!.body ? await (init!.body as Blob).text() : null,
    }
    requests.push(request)
    const work = Promise.resolve(server.answer?.(request) ?? null)
    const aborted = new Promise<never>((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
    })
    const answer = await Promise.race([work, aborted])
    if (answer === 'offline') throw new TypeError('Failed to fetch')
    if (answer) {
      const body = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? {})
      return new Response(body, { status: answer.status })
    }
    if (request.method === 'POST') {
      server.stored.set(request.url, request.body!)
      return Response.json({ Key: request.url })
    }
    const found = server.stored.get(request.url.replace('authenticated/', ''))
    if (found === undefined) return Response.json(storageError(404, 'not_found').body, { status: 400 })
    return new Response(found)
  }) as typeof fetch

  const listeners = new Set<() => void>()
  const session = {
    account: { userId: 'ann' },
    signInNeeded: false,
    accessToken: vi.fn(async () => 'token'),
    refresh: vi.fn(async () => 'fresh'),
    requireSignIn: vi.fn(async () => true),
    subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
  }
  const signInChanged = () => listeners.forEach((listener) => listener())

  const blobs = memoryBlobs()
  const lock = memoryLocks()
  const waits: number[] = []
  const start = (waitMs = 20) => {
    const files = createFiles({
      ...{ db, userId: 'ann', supabaseUrl: 'http://auth.test', publishableKey: 'key', lock, fetch: send },
      session: session as unknown as Session,
      blobs: blobs.of('ann'),
      waitMs: (failures) => (waits.push(failures), waitMs),
    })
    open.push(files)
    return files
  }
  const ids = async () => (await db.getAll<{ id: string }>('select id from attachments')).map(({ id }) => id)
  const kept = () => [...blobs.content.keys()].map((key) => key.replace('ann/', '')).sort()
  return { db, files: start(), start, server, requests, session, signInChanged, blobs, synced, waits, ids, kept }
}

/** As after an upload to the write API, applied or refused. */
async function emptyQueue(db: CommonPowerSyncDatabase) {
  for (let next = await nextUpload(db); next; next = await nextUpload(db)) await next.complete()
}
/** As when the rows of the server arrive, which queues nothing. */
const asSync = async (db: CommonPowerSyncDatabase, sql: string, values: string[] = []) => {
  await db.execute(sql, values)
  await emptyQueue(db)
}

type Setup = Awaited<ReturnType<typeof setup>>
/** A file whose row the server has, with this answer from storage. */
async function added({ db, files, ids }: Setup, file = text('hello')) {
  const before = await ids()
  await files.add(TASK, file)
  const id = (await ids()).find((one) => !before.includes(one))!
  await emptyQueue(db)
  return id
}
const becomes = (files: Files, id: string, state: string) =>
  vi.waitFor(() => expect(files.state(id)).toBe(state), 3000)
const settle = () => new Promise((resolve) => setTimeout(resolve, 120))

describe('adding a file', () => {
  it('keeps it here, and uploads it only once the server has the row', async () => {
    const { db, files, requests, ids, server } = await setup()
    await files.add(TASK, text('hello', 'Plan ü.txt'))
    const [id] = await ids()
    const path = `org/project/task/${id}`
    expect(files.state(id!)).toBe('pending')
    const queued = (await nextUpload(db))!
    expect(queued.body.ops).toEqual([
      {
        ...{ op: 'PUT', table: 'attachments', id },
        data: {
          ...{ org_id: 'org', project_id: 'project', task_id: 'task', uploader_membership_id: 'me' },
          ...{ name: 'Plan ü.txt', size: 5, mime_type: 'text/plain', path },
        },
      },
    ])
    await settle()
    expect(requests).toEqual([])

    await queued.complete()
    await becomes(files, id!, 'ready')
    expect(requests).toEqual([
      { method: 'POST', url: `task-files/${path}`, token: 'token', type: 'text/plain', body: 'hello' },
    ])
    expect(server.stored.size).toBe(1)
    // Still here, without another request.
    expect(await (await files.open({ id: id!, path, size: 5, mime_type: 'text/plain' })).text()).toBe('hello')
    expect(requests).toHaveLength(1)
  })

  it('refuses more than 50 MB at once, and keeps nothing', async () => {
    const { files, ids, kept, db } = await setup()
    const big = text('x')
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 })
    await expect(files.add(TASK, big)).rejects.toThrow('Files can have at most 50 MB.')
    expect([await ids(), kept(), await countUnsent(db)]).toEqual([[], [], 0])
  })

  it('says when the content cannot be kept, and attaches nothing', async () => {
    const { files, ids, blobs } = await setup()
    blobs.problems.put = new Error('QuotaExceededError')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(files.add(TASK, text('x'))).rejects.toThrow(FileError)
    log.mockRestore()
    expect(await ids()).toEqual([])
  })

  it('keeps nothing when the row cannot be written', async () => {
    const { files, kept, db } = await setup()
    await expect(files.add({ ...TASK, org_id: 'other' }, text('x'))).rejects.toThrow(FileError)
    await db.execute("insert into device_state (id) values ('signed_out')")
    await expect(files.add(TASK, text('x'))).rejects.toThrow('You signed out in another tab.')
    expect(kept()).toEqual([])
  })

  it('takes odd names and types', async () => {
    const context = await setup()
    await added(context, text('x', '😀'.repeat(300)))
    await added(context, text('x', '', 'not a type'))
    const rows = await context.db.getAll<{ name: string; mime_type: string }>('select * from attachments order by name')
    expect(rows.map(({ name, mime_type }) => [name, mime_type])).toEqual([
      ['File', ''],
      ['😀'.repeat(255), 'text/plain'],
    ])
    await vi.waitFor(() => expect(context.requests.map(({ type }) => type)).toContain('application/octet-stream'))
  })
})

describe('uploading', () => {
  it.each<[string, Answer]>([
    ['no connection', 'offline'],
    ['a server in trouble', { status: 503, body: {} }],
    ['too many requests', storageError(429, 'Too many')],
    ['a Wi-Fi login page', { status: 200, body: '<html>' }],
    ['a Wi-Fi login page that refuses', { status: 403, body: '<html>' }],
  ])('goes on by itself after %s', async (_, answer) => {
    const context = await setup()
    let times = 0
    context.server.answer = () => ((times += 1) <= 2 ? answer : null)
    const id = await added(context)
    await vi.waitFor(() => expect(times).toBeGreaterThan(0))
    await becomes(context.files, id, 'ready')
    expect(times).toBe(3)
    // Longer each time.
    expect(context.waits).toEqual([0, 1])
    expect(await countUnsent(context.db)).toBe(0)
  })

  it('does not hurry while it waits, but does when the network is back', async () => {
    const context = await setup()
    context.files.stop()
    const files = context.start(60_000)
    context.server.answer = () => 'offline'
    const id = await added({ ...context, files })
    await vi.waitFor(() => expect(context.requests).toHaveLength(1))
    await asSync(context.db, "insert into departments (id) values ('x')")
    await settle()
    expect(context.requests).toHaveLength(1)
    context.server.answer = null
    files.networkChanged()
    await becomes(files, id, 'ready')
  })

  it('is done when the file is there already, because an answer was lost', async () => {
    const context = await setup()
    context.server.answer = () => storageError(409, 'Duplicate')
    const id = await added(context)
    await becomes(context.files, id, 'ready')
    expect(context.kept()).toEqual([id])
  })

  it.each([
    [POLICY, 'The task does not take it.'],
    [storageError(413, 'Payload too large'), 'It is larger than the server takes.'],
    [storageError(400, 'InvalidKey'), 'The server did not accept it.'],
  ])('stops when storage refuses: %j', async (answer, reason) => {
    const context = await setup()
    context.server.answer = () => answer
    const id = await added(context)
    await becomes(context.files, id, 'failed')
    await settle()
    expect(context.requests).toHaveLength(1)
    const [row] = await context.db.getAll<{ error: string }>('select error from pending_files')
    expect(row!.error).toContain(reason)
    // Nothing of it is lost, also when the server took the row back.
    await asSync(context.db, 'delete from attachments')
    await settle()
    expect(await countUnsent(context.db)).toBe(1)
    expect(context.kept()).toEqual([id])
  })

  it('gets a new token when storage does not take the old one', async () => {
    const context = await setup()
    const bad = storageError(403, 'Unauthorized', '"exp" claim timestamp check failed')
    context.server.answer = ({ token }) => (token === 'fresh' ? null : bad)
    await becomes(context.files, await added(context), 'ready')
    expect(context.requests.map(({ token }) => token)).toEqual(['token', 'fresh'])
  })

  it('waits for the person to sign in again', async () => {
    const context = await setup()
    context.session.accessToken.mockRejectedValueOnce(new SignInNeededError())
    context.session.signInNeeded = true
    const id = await added(context)
    await settle()
    expect(context.requests).toEqual([])
    expect(context.files.state(id)).toBe('pending')
    context.session.accessToken.mockReset().mockResolvedValue('token')
    context.session.signInNeeded = false
    context.signInChanged()
    await becomes(context.files, id, 'ready')
  })

  it('sends each file once, from however many tabs, and goes on after a restart', async () => {
    const context = await setup()
    context.server.answer = () => 'offline'
    const ids = [await added(context, text('one')), await added(context, text('two'))]
    context.files.stop()
    context.requests.length = 0
    context.server.answer = null
    const [one, two] = [context.start(), context.start()]
    await vi.waitFor(async () => expect(await countUnsent(context.db)).toBe(0))
    for (const files of [one, two]) for (const id of ids) await becomes(files, id, 'ready')
    expect(context.requests.map(({ body }) => body)).toEqual(['one', 'two'])
  })

  it('lets one refused file not hold up the next', async () => {
    const context = await setup()
    context.server.answer = ({ body }) => (body === 'bad' ? POLICY : body === 'slow' ? { status: 500 } : null)
    const [bad, slow, good] = [
      await added(context, text('bad')),
      await added(context, text('slow')),
      await added(context, text('good')),
    ]
    await becomes(context.files, good, 'ready')
    expect([context.files.state(bad), context.files.state(slow)]).toEqual(['failed', 'pending'])
  })
})

describe('a file that cannot be sent', () => {
  it('does not hold up the ones after it, when its request always breaks', async () => {
    const context = await setup()
    context.server.answer = ({ body }) => (body === 'large' ? 'offline' : null)
    const large = await added(context, text('large'))
    const [one, two] = [await added(context, text('one')), await added(context, text('two'))]
    for (const id of [one, two]) await becomes(context.files, id, 'ready')
    expect(context.files.state(large)).toBe('pending')
    // It is still tried, and goes when it can.
    context.server.answer = null
    await becomes(context.files, large, 'ready')
  })

  it('does not hold up the ones after it for all others that break too', async () => {
    const context = await setup()
    context.server.answer = () => 'offline'
    const broken: string[] = []
    for (const n of [1, 2, 3, 4]) broken.push(await added(context, text(`large ${n}`)))
    const good = await added(context, text('good'))
    context.server.answer = ({ body }) => (body === 'good' ? null : 'offline')
    await becomes(context.files, good, 'ready')
    for (const id of broken) expect(context.files.state(id)).toBe('pending')
  })

  it('asks for few of them while there is no connection', async () => {
    const context = await setup()
    context.files.stop()
    for (const n of [1, 2, 3, 4, 5]) await added(context, text(String(n)))
    context.server.answer = () => 'offline'
    context.start(60_000)
    await settle()
    expect(context.requests).toHaveLength(2)
  })

  it('fails when its content cannot be read, and the others go', async () => {
    const context = await setup()
    context.files.stop()
    const [bad, good] = [await added(context, text('bad')), await added(context, text('good'))]
    context.blobs.problems.get = (id) => {
      if (id === bad) throw new DOMException('Internal error', 'UnknownError')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const files = context.start()
    await becomes(files, good, 'ready')
    await becomes(files, bad, 'failed')
    log.mockRestore()
    const [row] = await context.db.getAll<{ error: string }>('select error from pending_files')
    expect(row!.error).toBe('It can no longer be read on this device.')
  })

  it('fails too when only the request finds out that it cannot be read', async () => {
    const context = await setup()
    context.files.stop()
    const id = await added(context)
    const gone = new Blob(['hello'])
    gone.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('Gone', 'NotReadableError')) }) as Blob
    context.blobs.content.set(`ann/${id}`, gone)
    context.server.answer = () => 'offline'
    await becomes(context.start(), id, 'failed')
  })

  it('is tried again when reading it failed only once', async () => {
    const context = await setup()
    let times = 0
    context.blobs.problems.get = () => {
      if ((times += 1) === 1) throw new DOMException('The database is closing', 'InvalidStateError')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await becomes(context.files, await added(context), 'ready')
    log.mockRestore()
  })

  it('is tried again when reading it failed once, also after it could not be sent', async () => {
    const context = await setup()
    context.server.answer = () => 'offline'
    const id = await added(context)
    await vi.waitFor(() => expect(context.waits.length).toBeGreaterThan(1))
    let broken = 0
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Two short errors, with a read that worked in between.
    context.blobs.problems.get = () => {
      broken += 1
      if (broken === 1 || broken === 3) throw new DOMException('The database is closing', 'InvalidStateError')
    }
    await vi.waitFor(() => expect(broken).toBeGreaterThan(4), 3000)
    expect(context.files.state(id)).toBe('pending')
    context.server.answer = null
    await becomes(context.files, id, 'ready')
    log.mockRestore()
  })

  it('goes again when signing in breaks in a way nobody expected', async () => {
    const context = await setup()
    context.session.accessToken.mockRejectedValueOnce(new Error('the keychain is busy'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await becomes(context.files, await added(context), 'ready')
    log.mockRestore()
  })

  it('is sent anew when the network is back and the request hangs', async () => {
    const context = await setup()
    context.server.answer = () => new Promise<never>(() => {})
    const id = await added(context)
    await vi.waitFor(() => expect(context.requests).toHaveLength(1))
    context.server.answer = null
    context.files.networkChanged()
    await becomes(context.files, id, 'ready')
    expect(context.requests).toHaveLength(2)
    expect(context.waits).toEqual([])
  })

  it('does not break one on its way when another is tried again', async () => {
    const context = await setup()
    context.server.answer = () => POLICY
    const refused = await added(context, text('refused'))
    await becomes(context.files, refused, 'failed')
    context.server.answer = () => new Promise<never>(() => {})
    await added(context, text('slow'))
    await vi.waitFor(() => expect(context.requests).toHaveLength(2))
    await context.files.retry(refused)
    await settle()
    expect(context.requests).toHaveLength(2)
  })
})

describe('with somebody else signed in', () => {
  it('neither sends nor asks for anything', async () => {
    const context = await setup()
    context.session.account = { userId: 'bob' }
    const id = await added(context)
    await settle()
    const theirs = { id: 'b', path: 'org/project/task/b', size: 6, mime_type: '' }
    await expect(context.files.open(theirs)).rejects.toThrow(SignInNeededError)
    expect(context.requests).toEqual([])
    expect(context.files.state(id)).toBe('pending')
  })

  it('sends nothing after it stopped while reading the content', async () => {
    const context = await setup()
    context.blobs.problems.get = () => context.files.stop()
    await added(context)
    await settle()
    expect(context.requests).toEqual([])
  })
})

describe('retry and discard', () => {
  it('sends it again, with its row when the server had refused that', async () => {
    const context = await setup()
    const { db, files, server } = context
    server.answer = () => POLICY
    const id = await added(context)
    await becomes(files, id, 'failed')
    // The row is still there: only the file goes again.
    await files.retry(id)
    expect(await nextUpload(db)).toBeNull()
    await vi.waitFor(() => expect(context.requests).toHaveLength(2))
    await becomes(files, id, 'failed')

    await asSync(db, 'delete from attachments')
    server.answer = null
    await files.retry(id)
    const [again] = await context.ids()
    expect(again).not.toBe(id)
    expect(files.state(again!)).toBe('pending')
    const queued = (await nextUpload(db))!
    expect(queued.body.ops).toMatchObject([
      { op: 'PUT', table: 'attachments', id: again, data: { path: `org/project/task/${again}`, size: 5 } },
    ])
    await queued.complete()
    await becomes(files, again!, 'ready')
    expect(context.requests.at(-1)).toMatchObject({ url: `task-files/org/project/task/${again}`, body: 'hello' })
    expect([context.kept(), await countUnsent(db)]).toEqual([[again], 0])
  })

  it('discards one that is on its way', async () => {
    const context = await setup()
    context.server.answer = () => new Promise<never>(() => {})
    const id = await added(context)
    await vi.waitFor(() => expect(context.requests).toHaveLength(1))
    await context.files.discard(id)
    expect((await nextUpload(context.db))!.body.ops).toMatchObject([{ op: 'DELETE', table: 'attachments', id }])
    expect([context.kept(), await countUnsent(context.db)]).toEqual([[], 1])
    // The next one goes: the request did end.
    context.server.answer = null
    await becomes(context.files, await added(context), 'ready')
  })

  it('discards at the next start what was dismissed, which can be undone until then', async () => {
    const context = await setup()
    context.server.answer = () => POLICY
    const id = await added(context)
    await becomes(context.files, id, 'failed')
    await dismissRefusal(context.db, id)
    await settle()
    expect(await countUnsent(context.db)).toBe(0)
    expect(context.kept()).toEqual([id])
    context.files.stop()
    context.start()
    await vi.waitFor(() => expect(context.kept()).toEqual([]))
    expect(await context.ids()).toEqual([])
  })
})

describe('opening a file', () => {
  const theirs = { id: 'b', path: 'org/project/task/b', size: 6, mime_type: 'text/plain' }
  const theirRow = "insert into attachments (id, project_id) values ('b', 'project')"

  it('downloads it once and keeps it, also for offline', async () => {
    const { db, files, server, requests } = await setup()
    await asSync(db, theirRow)
    server.stored.set(`task-files/${theirs.path}`, 'theirs')
    const [one, two] = await Promise.all([files.open(theirs), files.open(theirs)])
    expect([await one.text(), await two.text(), one.type]).toEqual(['theirs', 'theirs', 'text/plain'])
    server.answer = () => 'offline'
    expect(await (await files.open(theirs)).text()).toBe('theirs')
    expect(requests.map(({ method, url }) => [method, url])).toEqual([
      ['GET', `authenticated/task-files/${theirs.path}`],
    ])
  })

  it('says why it cannot, and keeps nothing', async () => {
    const { db, files, server, kept } = await setup()
    await asSync(db, theirRow)
    await expect(files.open(theirs)).rejects.toThrow('This file is not uploaded yet, or it was removed.')
    server.answer = () => 'offline'
    await expect(files.open(theirs)).rejects.toThrow(UnreachableError)
    for (const body of ['<html>log in to the Wi-Fi</html>', 'the']) {
      server.answer = () => ({ status: 200, body })
      await expect(files.open(theirs)).rejects.toThrow(ApiError)
    }
    expect(kept()).toEqual([])
  })

  it('never hands out a type that could run script', async () => {
    const { db, files, server } = await setup()
    await asSync(db, theirRow)
    server.stored.set(`task-files/${theirs.path}`, 'theirs')
    for (const mime_type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'IMAGE/SVG+XML', '']) {
      expect((await files.open({ ...theirs, mime_type })).type, mime_type).toBe('application/octet-stream')
    }
    expect((await files.open({ ...theirs, mime_type: 'image/png' })).type).toBe('image/png')
  })

  it('does not keep one whose row left while it was loading', async () => {
    const { files, server, kept } = await setup()
    server.stored.set(`task-files/${theirs.path}`, 'theirs')
    expect(await (await files.open(theirs)).text()).toBe('theirs')
    expect(kept()).toEqual([])
  })
})

describe('files whose rows leave this device', () => {
  it('are deleted, but not what only this device has', async () => {
    const context = await setup()
    const [ready, other] = [await added(context), await added(context)]
    for (const id of [ready, other]) await becomes(context.files, id, 'ready')
    context.server.answer = () => 'offline'
    const mine = await added(context, text('mine'))
    await asSync(context.db, 'delete from attachments where id in (?, ?)', [ready, mine])
    await vi.waitFor(() => expect(context.kept()).toEqual([mine, other].sort()))
  })

  it('stay before the first sync, when the rows are only not here yet', async () => {
    const context = await setup()
    const id = await added(context)
    await becomes(context.files, id, 'ready')
    context.synced.value = false
    await asSync(context.db, 'delete from attachments')
    await settle()
    expect(context.kept()).toEqual([id])
  })
})

it.each([
  ['Plan ü 😀.pdf', 'Plan ü 😀.pdf'],
  ['../..\\C:\\x.txt', '.._.._C__x.txt'],
  ['invoice\u202efdp.exe', 'invoicefdp.exe'],
  ['a\r\nb\0.txt', 'ab.txt'],
  ['\u2066 \u2069', 'File'],
])('makes the name %j safe to save under', (name, safe) => expect(safeName(name)).toBe(safe))

it('counts a file once at sign-out, whether its row is uploaded or not', async () => {
  const context = await setup()
  context.server.answer = () => 'offline'
  await context.files.add(TASK, text('a'))
  expect(await countUnsent(context.db)).toBe(1)
  await emptyQueue(context.db)
  expect(await countUnsent(context.db)).toBe(1)
  context.server.answer = null
  context.files.networkChanged()
  await vi.waitFor(async () => expect(await countUnsent(context.db)).toBe(0))
})
