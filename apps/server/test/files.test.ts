import { createHash, createHmac, randomUUID } from 'node:crypto'
import { MAX_FILE_BYTES, type RejectionCode, type WriteOp } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteFiles } from '../src/jobs/deleteFiles'
import { emptyBin } from '../src/jobs/emptyBin'
import { createFileRemover } from '../src/storage'
import { addMember, testApp, type Person } from './helpers/app'
import { as } from './helpers/as'
import { createOrg, createUser, secretKey, sql, supabaseUrl, uniqueEmail } from './helpers/db'
import { addProject, type TestProject } from './helpers/projects'

/*
 * Files on tasks: section 8 of docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md.
 * The write API, Supabase Storage itself as a device uses it, and removing what nobody has any
 * more. Who may add and remove rows is checked for everybody in projects.matrix.test.ts.
 */

afterAll(() => sql.end())

const removeFiles = createFileRemover(supabaseUrl, secretKey)
const { call } = testApp({ removeFiles })
const send = (by: { token: string }, ops: unknown[], through = call) =>
  through(
    ...(['POST', '/sync/transactions', by.token] as const),
    { clientTxId: randomUUID(), ops },
    { 'x-client-schema': '1' },
  )
const applied = { status: 200, body: { applied: true } }
const rejected = (code: RejectionCode) => ({ status: 200, body: { applied: false, code } })

let orgId: string
let admin: Person // on no project
let manager: Person
let member: Person
let guest: Person
let stranger: Person // on no project
let outsider: Person // admin of another company
let deactivated: Person // still on the project

beforeAll(async () => {
  const founder = await createUser(uniqueEmail('admin'))
  const company = await createOrg(founder.id)
  orgId = company.orgId
  admin = { ...founder, membershipId: company.membershipId }
  manager = await addMember(orgId, 'member')
  await sql`update memberships set can_manage_projects = true where id = ${manager.membershipId}`
  member = await addMember(orgId, 'member')
  guest = await addMember(orgId, 'guest')
  stranger = await addMember(orgId, 'member')
  deactivated = await addMember(orgId, 'member', 'deactivated')
  const other = await createUser(uniqueEmail('outsider'))
  outsider = { ...other, membershipId: (await createOrg(other.id)).membershipId }
})

let project: TestProject
beforeEach(async () => {
  project = await addProject(
    ...([orgId, manager] as const),
    [[manager, 'manager'], [member], [guest], [deactivated]],
    member,
  )
})

const pathOf = (id: string, task = project.task) => `${orgId}/${project.id}/${task}/${id}`
type Put = WriteOp & { data: Record<string, unknown> }
const newFile = (by: Person, data: Record<string, unknown> = {}, id: string = randomUUID()): Put => ({
  ...{ op: 'PUT', table: 'attachments', id },
  data: {
    ...{ org_id: orgId, project_id: project.id, task_id: project.task, name: 'plan.pdf', size: 4 },
    ...{ uploader_membership_id: by.membershipId, mime_type: 'application/pdf', path: pathOf(id) },
    ...data,
  },
})
const remove = (id: string): WriteOp => ({ op: 'DELETE', table: 'attachments', id })
const row = async (id: string) => (await sql`select * from attachments where id = ${id}`)[0]
/** A row that is already there. */
async function attached(by: Person, data: Record<string, unknown> = {}) {
  const op = newFile(by, data)
  expect(await send(by, [op])).toEqual(applied)
  return op.id
}
const bin = () => sql`update tasks set deleted_at = now() where id = ${project.task}`
const archive = () => sql`update projects set archived_at = now() where id = ${project.id}`

const object = (method: string, path: string, by: { token: string } | null, more: RequestInit = {}) =>
  fetch(`${supabaseUrl}/storage/v1/object/${path}`, {
    ...{ method, ...more },
    headers: {
      ...(by ? { authorization: `Bearer ${by.token}` } : {}),
      ...(more.body ? { 'content-type': 'application/pdf' } : {}),
      ...(more.headers as Record<string, string>),
    },
  })
const upload = (by: { token: string } | null, path: string, body: RequestInit['body'] = 'file') =>
  object('POST', `task-files/${path}`, by, { body })
const stored = async (path: string) =>
  (await sql`select from storage.objects where bucket_id = 'task-files' and name = ${path}`).length === 1
const read = async (by: { token: string } | null, path: string) => {
  const res = await object('GET', `authenticated/task-files/${path}`, by)
  const text = await res.text()
  return res.ok ? text : null
}
const recorded = async (path: string) =>
  (await sql`select from files_to_delete where path = ${path}`).length === 1

/** The key S3 clients sign with: the anonymous one of every local `supabase start`, not a secret. */
const s3Key = (() => {
  const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = { iss: 'supabase-demo', role: 'anon', exp: 1983812996 }
  const content = `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64(claims)}`
  const secret = 'super-secret-jwt-token-with-at-least-32-characters-long'
  return `${content}.${createHmac('sha256', secret).update(content).digest('base64url')}`
})()

/** As an S3 client signs with a person's token (AWS Signature Version 4). */
function s3(method: string, path: string, by: { token: string }, body = '') {
  const url = new URL(`${supabaseUrl}/storage/v1/s3/${path}`)
  const sha = (text: string) => createHash('sha256').update(text).digest('hex')
  const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest()
  const at = new Date().toISOString().replace(/[-:]|\.\d+/g, '')
  const headers: Record<string, string> = {
    ...{ host: url.host, 'x-amz-content-sha256': sha(body), 'x-amz-date': at },
    'x-amz-security-token': by.token,
  }
  const names = Object.keys(headers).join(';')
  const lines = Object.entries(headers).map(([name, value]) => `${name}:${value}\n`)
  const asked = [method, url.pathname, '', lines.join(''), names, sha(body)].join('\n')
  const scope = [at.slice(0, 8), 'local', 's3', 'aws4_request']
  const key = scope.reduce<string | Buffer>(hmac, `AWS4${s3Key}`)
  const signature = createHmac('sha256', key)
    .update(['AWS4-HMAC-SHA256', at, scope.join('/'), sha(asked)].join('\n'))
    .digest('hex')
  const credential = `Credential=stub/${scope.join('/')}`
  const authorization = `AWS4-HMAC-SHA256 ${credential}, SignedHeaders=${names}, Signature=${signature}`
  return fetch(url, { method, headers: { ...headers, authorization }, ...(body ? { body } : {}) })
}

describe('adding a file to a task', () => {
  it('stores the row, for guests too', async () => {
    const op = newFile(guest)
    expect(await send(guest, [op])).toEqual(applied)
    expect(await row(op.id)).toMatchObject({ ...op.data, size: '4' })
  })

  it('is applied once when the same row comes again, and never changes', async () => {
    const op = newFile(member)
    expect(await send(member, [op, op])).toEqual(applied)
    expect(await send(member, [{ ...op, data: { ...op.data, name: 'other.pdf' } }])).toEqual(rejected('invalid'))
    const patch = (data: object) => ({ op: 'PATCH', table: 'attachments', id: op.id, data })
    expect(await send(member, [patch({ name: 'other.pdf' })])).toEqual(rejected('invalid'))
    expect(await send(member, [patch({ name: 'plan.pdf' })])).toEqual(applied)
    expect(await row(op.id)).toMatchObject({ name: 'plan.pdf' })
  })

  it('needs a live task of an open project', async () => {
    const other = await addProject(orgId, manager, [[manager, 'manager'], [member]])
    for (const data of [
      ...[{ task_id: other.task }, { task_id: randomUUID() }, { project_id: other.id }],
      { org_id: randomUUID() },
    ]) {
      expect(await send(member, [newFile(member, data)]), JSON.stringify(data)).toEqual(rejected('not_found'))
    }
    await bin()
    for (const by of [member, manager, admin]) {
      expect(await send(by, [newFile(by)])).toEqual(rejected('not_found'))
    }
    await sql`update tasks set deleted_at = null where id = ${project.task}`
    await archive()
    expect(await send(member, [newFile(member)])).toEqual(rejected('project_archived'))
  })

  it('takes the id of a removed file from nobody', async () => {
    const id = await attached(guest)
    expect((await upload(guest, pathOf(id))).status).toBe(200)
    await sql`delete from attachments where id = ${id}`
    for (const by of [member, guest, manager]) {
      const again = newFile(by, {}, id)
      expect(await send(by, [again])).toEqual(rejected('not_found'))
      const direct = as(by.id, (tx) => tx`insert into attachments ${tx({ id, ...again.data })}`)
      await expect(direct).rejects.toMatchObject({ message: 'not_found' })
      expect(await read(by, pathOf(id))).toBeNull()
    }
    // Nor within the transaction that removes it.
    const op = newFile(member)
    expect(await send(member, [op, remove(op.id), op])).toEqual(rejected('not_found'))
  })

  it('waits for a removal of the same id that has not ended, and then refuses', async () => {
    const id = await attached(member)
    let insert: Promise<unknown> = Promise.resolve()
    await sql.begin(async (tx) => {
      await tx`delete from attachments where id = ${id}`
      insert = as(member.id, (own) => own`insert into attachments ${own({ id, ...newFile(member, {}, id).data })}`)
      insert.catch(() => {})
      await vi.waitFor(async () => {
        const waits = await sql`select from pg_stat_activity
          where wait_event_type = 'Lock' and query like 'insert into attachments%'`
        expect(waits).toHaveLength(1)
      }, 5000)
    })
    await expect(insert).rejects.toMatchObject({ message: 'not_found' })
    expect(await row(id)).toBeUndefined()
  })

  it('takes only the path of the row', async () => {
    const id = randomUUID()
    const paths = [
      ...[pathOf(randomUUID()), pathOf(id, project.subtask), `${pathOf(id)}/x`, `/${pathOf(id)}`],
      ...[id, `${randomUUID()}/${project.id}/${project.task}/${id}`, pathOf(id).toUpperCase(), '', null],
    ]
    for (const path of paths) {
      expect(await send(member, [newFile(member, { path }, id)]), String(path)).toEqual(rejected('invalid'))
    }
    expect(await row(id)).toBeUndefined()
  })

  it('takes up to 50 MB, and refuses bad details', async () => {
    const id = await attached(member, { size: MAX_FILE_BYTES, name: 'x'.repeat(255), mime_type: '' })
    expect(await row(id)).toMatchObject({ size: String(50 * 1024 * 1024) })
    await attached(member, { size: 0 })
    const bad = [
      ...[{ size: MAX_FILE_BYTES + 1 }, { size: -1 }, { size: 1.5 }, { size: '4' }, { size: null }],
      ...[{ name: '' }, { name: 'x'.repeat(256) }, { name: null }, { name: 'a\0b' }],
      ...[{ mime_type: 'x'.repeat(256) }, { mime_type: null }],
    ]
    for (const data of bad) {
      expect(await send(member, [newFile(member, data)]), JSON.stringify(data).slice(0, 60)).toEqual(
        rejected('invalid'),
      )
    }
    expect(await send(member, [newFile(member, { url: 'https://example.com' })])).toEqual(
      rejected('unknown_field'),
    )
  })

  it('says in which company it was refused, also when only the id tells', async () => {
    const id = await attached(manager)
    expect(await send(member, [remove(id)])).toEqual(rejected('forbidden'))
    const [refusal] = await sql`select org_id from write_rejections where user_id = ${member.id}
      order by created_at desc limit 1`
    expect(refusal).toEqual({ org_id: orgId })
  })
})

describe('removing a file from a task', () => {
  it('takes the row and then the file', async () => {
    const id = await attached(member)
    const kept = await attached(member)
    for (const one of [id, kept]) expect((await upload(member, pathOf(one))).status).toBe(200)
    expect(await send(member, [remove(id)])).toEqual(applied)
    expect(await row(id)).toBeUndefined()
    await vi.waitFor(async () => expect(await stored(pathOf(id))).toBe(false), 5000)
    expect(await stored(pathOf(kept))).toBe(true)
  })

  it('is no mistake when somebody else was faster', async () => {
    const id = await attached(member)
    expect(await send(manager, [remove(id)])).toEqual(applied)
    expect(await send(member, [remove(id)])).toEqual(applied)
  })

  it('leaves the file when the transaction is refused', async () => {
    const id = await attached(member)
    await upload(member, pathOf(id))
    const removed = vi.fn(async () => {})
    const { call: through } = testApp({ removeFiles: removed })
    expect(await send(member, [remove(id), newFile(manager)], through)).toEqual(rejected('forbidden'))
    expect(await row(id)).toBeDefined()
    expect(await recorded(pathOf(id))).toBe(false)
    expect(removed).not.toHaveBeenCalled()
  })

  it('answers although storage is down, and remembers the file for the daily job', async () => {
    const id = await attached(member)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { call: through } = testApp({ removeFiles: () => Promise.reject(new Error('down')) })
      expect(await send(member, [remove(id)], through)).toEqual(applied)
      await vi.waitFor(() => expect(log).toHaveBeenCalled())
    } finally {
      log.mockRestore()
    }
    expect(await recorded(pathOf(id))).toBe(true)
  })
})

describe('the files of rows that are gone', () => {
  it('are recorded however the row goes', async () => {
    const [direct, below] = [await attached(member), await attached(member)]
    await as(member.id, (tx) => tx`delete from attachments where id = ${direct}`)
    expect(await recorded(pathOf(direct))).toBe(true)
    expect(await recorded(pathOf(below))).toBe(false)
    await sql`delete from projects where id = ${project.id}`
    expect(await recorded(pathOf(below))).toBe(true)
  })

  it('cannot be read or written by people', async () => {
    for (const run of [
      () => as(admin.id, (tx) => tx`select from files_to_delete`),
      () => as(admin.id, (tx) => tx`insert into files_to_delete (path) values ('x')`),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: '42501' })
    }
  })

  it('are kept while a row still has them, and stay recorded', async () => {
    const [held, gone] = [await attached(member), await attached(member)].map((id) => pathOf(id))
    await sql`delete from attachments where path = ${gone!}`
    await sql`insert into files_to_delete (path, created_at) values (${held!}, now() - interval '2 days')`
    const removed: string[] = []
    await deleteFiles(sql, async (paths) => void removed.push(...paths), [held!, gone!])
    expect(removed).toEqual([gone])
    // Forgetting it could forget a row that was deleted a moment ago.
    expect(await recorded(held!)).toBe(true)
    // Nothing left to ask for.
    const none = vi.fn(async () => {})
    await deleteFiles(sql, none, [held!])
    expect(none).not.toHaveBeenCalled()
  })

  it('stay recorded when the row goes while others are removed', async () => {
    const [old, late] = [await attached(member), await attached(member)].map((id) => pathOf(id))
    await sql`delete from attachments where path = ${old!}`
    await sql`update files_to_delete set created_at = now() - interval '2 days' where path = ${old!}`
    const meanwhile = async () => void (await sql`delete from attachments where path = ${late!}`)
    await deleteFiles(sql, meanwhile, [old!, late!])
    expect([await recorded(old!), await recorded(late!)]).toEqual([false, true])
  })

  it('are removed again for a day, because an upload may still have been on its way', async () => {
    const path = pathOf(await attached(member))
    await sql`delete from attachments where path = ${path}`
    const removed: string[] = []
    const run = () => emptyBin(sql, async (paths) => void removed.push(...paths), new Date(0))
    await deleteFiles(sql, async (paths) => void removed.push(...paths), [path])
    await run()
    expect(removed.filter((one) => one === path)).toHaveLength(2)
    await sql`update files_to_delete set created_at = now() - interval '25 hours' where path = ${path}`
    await run()
    expect(removed.filter((one) => one === path)).toHaveLength(3)
    expect(await recorded(path)).toBe(false)
  })
})

describe('the bucket', () => {
  it('is private, and takes 50 MB and no more', async () => {
    const [bucket] = await sql`select public, file_size_limit from storage.buckets where id = 'task-files'`
    expect(bucket).toEqual({ public: false, file_size_limit: String(MAX_FILE_BYTES) })
    const [full, over] = [await attached(member), await attached(member)].map((id) => pathOf(id))
    expect((await upload(member, full!, new Uint8Array(MAX_FILE_BYTES))).status).toBe(200)
    expect((await upload(member, over!, new Uint8Array(MAX_FILE_BYTES + 1))).ok).toBe(false)
    expect(await stored(over!)).toBe(false)
    await removeFiles([full!])
  }, 60_000)

  it('takes a file only for a row, from who added it', async () => {
    const path = pathOf(await attached(guest))
    for (const by of [manager, member, admin, stranger, outsider, null]) {
      expect((await upload(by, path)).ok).toBe(false)
    }
    expect((await upload(guest, pathOf(randomUUID()))).ok).toBe(false)
    expect((await upload(guest, `${path}/x`)).ok).toBe(false)
    expect(await stored(path)).toBe(false)
    expect((await upload(guest, path)).status).toBe(200)
  })

  it('takes nothing for a task in the bin, an archived project, or after leaving', async () => {
    const path = pathOf(await attached(member))
    const refuses = async (why: string) => expect((await upload(member, path)).ok, why).toBe(false)
    await bin()
    await refuses('bin')
    await sql`update tasks set deleted_at = null where id = ${project.task}`
    await archive()
    await refuses('archived')
    await sql`update projects set archived_at = null where id = ${project.id}`
    const place = sql`project_id = ${project.id} and membership_id = ${member.membershipId}`
    await sql`delete from project_members where ${place}`
    await refuses('removed')
    expect(await stored(path)).toBe(false)
  })

  it('takes nothing once the row is deleted', async () => {
    const id = await attached(member)
    await sql`delete from attachments where id = ${id}`
    expect((await upload(member, pathOf(id))).ok).toBe(false)
    expect(await stored(pathOf(id))).toBe(false)
  })

  it('shows a file to everybody who sees the project, and to nobody else', async () => {
    const path = pathOf(await attached(member))
    await upload(member, path)
    for (const by of [admin, manager, member, guest]) expect(await read(by, path)).toBe('file')
    for (const by of [stranger, outsider, deactivated, null]) expect(await read(by, path)).toBeNull()
    // Still readable, as the task itself is.
    await bin()
    await archive()
    for (const by of [admin, guest]) expect(await read(by, path)).toBe('file')
    await sql`delete from project_members where membership_id = ${guest.membershipId}`
    expect(await read(guest, path)).toBeNull()
  })

  it('shows nobody a file whose row is gone', async () => {
    const id = await attached(member)
    await upload(member, pathOf(id))
    await sql`delete from attachments where id = ${id}`
    for (const by of [admin, member]) expect(await read(by, pathOf(id))).toBeNull()
  })

  it('lets nobody replace, move, copy or delete a file', async () => {
    const [id, free] = [await attached(member), await attached(member)]
    const path = pathOf(id)
    await upload(member, path)
    for (const by of [member, manager, admin]) {
      const again = { body: 'other', headers: { 'x-upsert': 'true' } }
      expect((await object('POST', `task-files/${path}`, by, again)).ok).toBe(false)
      expect((await object('PUT', `task-files/${path}`, by, { body: 'other' })).ok).toBe(false)
      await object('DELETE', `task-files/${path}`, by)
      await object('DELETE', 'task-files', by, {
        ...{ body: JSON.stringify({ prefixes: [path] }), headers: { 'content-type': 'application/json' } },
      })
      const move = { bucketId: 'task-files', sourceKey: path, destinationKey: pathOf(free) }
      const json = { body: JSON.stringify(move), headers: { 'content-type': 'application/json' } }
      expect((await object('POST', 'move', by, json)).ok).toBe(false)
      expect(await stored(path)).toBe(true)
      expect(await read(member, path)).toBe('file')
    }
  })

  // Whoever has such an address needs no permission any more when they use it.
  it.each(['false', 'true'])('gives no address to upload to, with x-upsert %s', async (upsert) => {
    const path = pathOf(await attached(member))
    const headers = { 'x-upsert': upsert }
    for (const when of ['before the upload', 'after it']) {
      const res = await object('POST', `upload/sign/task-files/${path}`, member, { headers })
      expect(await res.json(), when).toMatchObject({ statusCode: '403' })
      if (when === 'before the upload') expect((await upload(member, path)).status).toBe(200)
    }
    expect(await read(member, path)).toBe('file')
  })

  it('takes a file in no other way than the app sends it', async () => {
    const [from, to] = [await attached(member), await attached(member)].map((id) => pathOf(id))
    await upload(member, from!)
    const copy = { bucketId: 'task-files', sourceKey: from, destinationKey: to }
    const json = { body: JSON.stringify(copy), headers: { 'content-type': 'application/json' } }
    expect((await object('POST', 'copy', member, json)).ok).toBe(false)
    const base64 = (value: string) => Buffer.from(value).toString('base64')
    const resumable = await fetch(`${supabaseUrl}/storage/v1/upload/resumable`, {
      method: 'POST',
      headers: {
        ...{ authorization: `Bearer ${member.token}`, 'tus-resumable': '1.0.0', 'upload-length': '4' },
        'upload-metadata': `bucketName ${base64('task-files')},objectName ${base64(to!)}`,
      },
    })
    expect(resumable.status).toBe(403)
    expect(await stored(to!)).toBe(false)
    expect((await upload(member, to!)).status).toBe(200)
  })

  it('takes, gives and lists nothing by the S3 protocol', async () => {
    const [there, to] = [await attached(member), await attached(member)].map((id) => pathOf(id))
    await upload(member, there!)
    const put = await s3('PUT', `task-files/${to}`, member, 'file')
    // Refused for the permission, not for how the request is signed.
    expect(await put.text()).toContain('<Code>AccessDenied</Code>')
    expect(await stored(to!)).toBe(false)
    expect((await s3('GET', `task-files/${there}`, member)).ok).toBe(false)
    const list = await s3('GET', 'task-files', member)
    expect([list.status, (await list.text()).includes(there!)]).toEqual([200, false])
  })

  it('lists nothing, and gives no address that outlives the permission to read', async () => {
    const path = pathOf(await attached(member))
    await upload(member, path)
    const json = (body: object) => ({
      ...{ body: JSON.stringify(body), headers: { 'content-type': 'application/json' } },
    })
    const folder = path.slice(0, path.lastIndexOf('/'))
    const list = await object('POST', 'list/task-files', member, json({ prefix: folder }))
    expect(await list.json()).toEqual([])
    const signed = await object('POST', `sign/task-files/${path}`, member, json({ expiresIn: 31_536_000 }))
    expect(signed.ok).toBe(false)
    expect(await read(member, path)).toBe('file')
  })
})
