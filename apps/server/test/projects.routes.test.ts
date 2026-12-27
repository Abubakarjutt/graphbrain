import { randomInt, randomUUID } from 'node:crypto'
import type { Role } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ageProjects } from '../src/jobs/ageProjects'
import { startDaily } from '../src/jobs/daily'
import { emptyBin } from '../src/jobs/emptyBin'
import { createFileRemover } from '../src/storage'
import { addMember, testApp, type Person } from './helpers/app'
import { createOrg, createUser, secretKey, sql, supabaseUrl, uniqueEmail } from './helpers/db'
import { addProject, insertRow, PROJECT_TABLES, type TestProject } from './helpers/projects'

/*
 * What people do only while online, and the daily jobs: sections 5, 6 and 11 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md.
 */

afterAll(() => sql.end())

const DAY = 24 * 60 * 60 * 1000

const { call, removed } = testApp()
let orgId: string
let admin: Person
beforeEach(async () => {
  removed.length = 0
  const user = await createUser(uniqueEmail('admin'))
  const org = await createOrg(user.id)
  orgId = org.orgId
  admin = { ...user, membershipId: org.membershipId }
})

const done = { status: 204, body: null }
const refused = (status: number, code: string) => ({ status, body: { code } })
const forbidden = refused(403, 'forbidden')
const notFound = refused(404, 'not_found')

/** An admin of another company. */
async function outsider() {
  const user = await createUser(uniqueEmail('outsider'))
  const org = await createOrg(user.id)
  return { person: { ...user, membershipId: org.membershipId }, orgId: org.orgId }
}

const pathsOf = async (projectId: string) =>
  (await sql`select path from attachments where project_id = ${projectId} order by path`).map(
    (row) => row.path as string,
  )
/** Paths of deleted rows whose files are not removed yet. */
const recorded = async (org: string) =>
  (await sql`select path from files_to_delete where starts_with(path, ${org}) order by path`).map(
    (row) => row.path as string,
  )
const exists = async (table: string, id: string) =>
  (await sql`select from ${sql(table)} where id = ${id}`).length === 1

function addFile(project: TestProject, task: string, by = admin, org = orgId) {
  const id = randomUUID()
  return insertRow('attachments', {
    ...{ id, org_id: org, project_id: project.id, task_id: task, name: 'b.txt', size: 1 },
    ...{ uploader_membership_id: by.membershipId, mime_type: 'text/plain' },
    path: `${org}/${project.id}/${task}/${id}`,
  })
}

describe('PATCH /orgs/:orgId/members/:id/manage-projects', () => {
  const allow = (by: Person, id: string, allowed: unknown = true, org = orgId) =>
    call('PATCH', `/orgs/${org}/members/${id}/manage-projects`, by.token, { allowed })
  const allowed = async (id: string) =>
    (await sql`select can_manage_projects as on from memberships where id = ${id}`)[0]!.on

  it('lets an admin switch it on and off, recorded as their action', async () => {
    const member = await addMember(orgId, 'member')
    expect(await allow(admin, member.membershipId)).toEqual(done)
    expect(await allowed(member.membershipId)).toBe(true)
    const [event] = await sql`select actor_id, after -> 'can_manage_projects' as after
      from audit_events where entity_id = ${member.membershipId} and action = 'update'`
    expect(event).toEqual({ actor_id: admin.id, after: true })
    expect(await allow(admin, member.membershipId, false)).toEqual(done)
    expect(await allowed(member.membershipId)).toBe(false)
  })

  it.each(['hr', 'finance', 'member', 'guest'] as const)('is forbidden to %s', async (role) => {
    const actor = await addMember(orgId, role)
    expect(await allow(actor, actor.membershipId)).toMatchObject(forbidden)
    expect(await allowed(actor.membershipId)).toBe(false)
  })

  it('is never given to a guest', async () => {
    const guest = await addMember(orgId, 'guest')
    expect(await allow(admin, guest.membershipId)).toMatchObject(refused(409, 'guest'))
    expect(await allowed(guest.membershipId)).toBe(false)
    expect(await allow(admin, guest.membershipId, false)).toEqual(done)
    // The database keeps to it as well, whoever writes.
    await sql`update memberships set can_manage_projects = true where id = ${guest.membershipId}`
    expect(await allowed(guest.membershipId)).toBe(false)
    const [check] = await sql`select convalidated from pg_constraint
      where conname = 'memberships_guest_no_projects'`
    expect(check).toEqual({ convalidated: true })
  })

  it('is lost by becoming a guest, and does not come back with another role', async () => {
    const member = await addMember(orgId, 'member')
    await allow(admin, member.membershipId)
    for (const role of ['guest', 'member']) {
      const path = `/orgs/${orgId}/members/${member.membershipId}/role`
      expect(await call('PATCH', path, admin.token, { role })).toEqual(done)
      expect(await allowed(member.membershipId), role).toBe(false)
    }
  })

  it('tells the admins when a project is left without a manager', async () => {
    const manager = await addMember(orgId, 'member')
    await allow(admin, manager.membershipId)
    const project = await addProject(orgId, manager, [[manager, 'manager']])
    const second = await addMember(orgId, 'admin')
    expect(await allow(admin, manager.membershipId, false)).toEqual(done)
    const told = await sql`select user_id from notifications
      where project_id = ${project.id} and type = 'no_manager'`
    // Not the admin who did it.
    expect(told.map((row) => row.user_id)).toEqual([second.id])
  })

  it('is forbidden to a former admin and to other companies', async () => {
    const member = await addMember(orgId, 'member')
    const former = await addMember(orgId, 'admin', 'deactivated')
    const { person, orgId: otherOrg } = await outsider()
    expect(await allow(former, member.membershipId)).toMatchObject(forbidden)
    expect(await allow(person, member.membershipId)).toMatchObject(forbidden)
    expect(await allow(person, member.membershipId, true, otherOrg)).toMatchObject(notFound)
    expect(await allowed(member.membershipId)).toBe(false)
  })

  it('answers unknown ids, bad values and nobody', async () => {
    for (const id of [randomUUID(), 'x']) expect(await allow(admin, id)).toMatchObject(notFound)
    expect(await allow(admin, admin.membershipId, 'yes')).toMatchObject(refused(400, 'invalid'))
    const path = `/orgs/${orgId}/members/${admin.membershipId}/manage-projects`
    expect((await call('PATCH', path, null, { allowed: true })).status).toBe(401)
  })
})

describe('DELETE /orgs/:orgId/projects/:id', () => {
  const remove = (by: Person, id: string, confirmName: unknown = 'Website', org = orgId, send = call) =>
    send('DELETE', `/orgs/${org}/projects/${id}`, by.token, { confirmName })

  it('removes everything below the project and then its files, and nothing else', async () => {
    const [project, other] = [
      await addProject(orgId, admin, [[admin, 'manager']]),
      await addProject(orgId, admin, [[admin, 'manager']]),
    ]
    await addFile(project, project.subtask)
    await sql`update tasks set deleted_at = now() where id = ${project.subtask}`
    const paths = await pathsOf(project.id)
    expect(paths).toHaveLength(2)

    expect(await remove(admin, project.id)).toEqual(done)
    await vi.waitFor(async () => expect(await recorded(orgId)).toEqual([]))
    expect(removed.sort()).toEqual(paths)
    for (const table of PROJECT_TABLES) {
      const column = table === 'projects' ? 'id' : 'project_id'
      const left = await sql`select from ${sql(table)} where ${sql(column)} = ${project.id}`
      expect(left, table).toHaveLength(0)
    }
    expect(await exists('projects', other.id)).toBe(true)
    expect(await pathsOf(other.id)).toHaveLength(1)
    const [event] = await sql`select actor_id from audit_events
      where entity_id = ${project.id} and action = 'delete'`
    expect(event).toEqual({ actor_id: admin.id })
  })

  it('also removes an archived project, by an admin who is not on it', async () => {
    const member = await addMember(orgId, 'member')
    const project = await addProject(orgId, member, [[member]])
    await sql`update projects set archived_at = now() where id = ${project.id}`
    expect(await remove(admin, project.id)).toEqual(done)
    expect(await exists('projects', project.id)).toBe(false)
  })

  it('wants the name of the project', async () => {
    const project = await addProject(orgId, admin, [[admin, 'manager']])
    for (const name of ['', 'website', 'Web']) {
      const answer = await remove(admin, project.id, name)
      expect(answer, name).toMatchObject(refused(400, 'name_mismatch'))
    }
    expect(await remove(admin, project.id, 1)).toMatchObject(refused(400, 'invalid'))
    expect(await exists('projects', project.id)).toBe(true)
    expect(removed).toEqual([])
    // Spaces around it are no difference that anybody sees.
    expect(await remove(admin, project.id, ' Website ')).toEqual(done)
  })

  it.each(['hr', 'finance', 'member', 'guest'] as Role[])('is forbidden to %s', async (role) => {
    const actor = await addMember(orgId, role)
    await sql`update memberships set can_manage_projects = true where id = ${actor.membershipId}`
    const project = await addProject(orgId, admin, [[actor, 'manager']])
    expect(await remove(actor, project.id)).toMatchObject(forbidden)
    expect(await exists('projects', project.id)).toBe(true)
  })

  it('does not reach into another company, and answers unknown ids', async () => {
    const project = await addProject(orgId, admin, [])
    const { person, orgId: otherOrg } = await outsider()
    expect(await remove(person, project.id)).toMatchObject(forbidden)
    expect(await remove(person, project.id, 'Website', otherOrg)).toMatchObject(notFound)
    expect(await exists('projects', project.id)).toBe(true)
    for (const id of [randomUUID(), 'x']) expect(await remove(admin, id)).toMatchObject(notFound)
    expect(removed).toEqual([])
  })

  it('does not wait for storage, and holds no lock meanwhile', async () => {
    const project = await addProject(orgId, admin, [])
    const other = await addProject(orgId, admin, [])
    const paths = await pathsOf(project.id)
    let finish = () => {}
    const slow = testApp({ removeFiles: () => new Promise((resolve) => (finish = resolve)) })
    expect(await remove(admin, project.id, 'Website', orgId, slow.call)).toEqual(done)
    expect(await exists('projects', project.id)).toBe(false)
    expect(await recorded(orgId)).toEqual(paths)
    // Needs the lock of the same company.
    expect(await remove(admin, other.id)).toEqual(done)
    finish()
    await vi.waitFor(async () => expect(await recorded(orgId)).toEqual([]))
  })

  it('remembers files that cannot be removed, for the daily job', async () => {
    const project = await addProject(orgId, admin, [])
    const paths = await pathsOf(project.id)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const broken = testApp({ removeFiles: () => Promise.reject(new Error('storage is down')) })
      expect(await remove(admin, project.id, 'Website', orgId, broken.call)).toEqual(done)
      await vi.waitFor(() => expect(log).toHaveBeenCalled())
    } finally {
      log.mockRestore()
    }
    expect(await exists('projects', project.id)).toBe(false)
    expect(await recorded(orgId)).toEqual(paths)

    const later: string[] = []
    await emptyBin(sql, async (some) => void later.push(...some), new Date(0))
    expect(later).toEqual(expect.arrayContaining(paths))
    expect(await recorded(orgId)).toEqual([])
  })
})

describe('the daily jobs', () => {
  let project: TestProject
  let now: Date
  beforeEach(async () => {
    project = await addProject(orgId, admin, [[admin, 'manager']])
    // They read every company, and other test files have rows of today. A time long ago
    // keeps each test to the rows it makes itself.
    now = new Date(Date.UTC(1950, 0, 1) + randomInt(7000) * DAY + randomInt(DAY))
  })
  const ago = (days: number) => new Date(now.getTime() - days * DAY)
  // Without a signed-in user, so the database keeps this moment.
  const bin = (task: string, days: number) =>
    sql`update tasks set deleted_at = ${ago(days)} where id = ${task}`
  const empty = async (removeFiles?: (paths: string[]) => Promise<void>) => {
    const paths: string[] = []
    await emptyBin(sql, removeFiles ?? (async (some) => void paths.push(...some)), now)
    // An earlier run that failed can have left tasks from even longer ago.
    return paths.filter((path) => path.startsWith(orgId)).sort()
  }

  describe('emptyBin', () => {
    it('removes tasks after 30 days with their subtasks and files', async () => {
      await addFile(project, project.subtask)
      const paths = await pathsOf(project.id)
      expect(paths).toHaveLength(2)
      await bin(project.task, 30.01) // takes the subtask along
      expect(await empty()).toEqual(paths)
      for (const id of [project.task, project.subtask]) expect(await exists('tasks', id)).toBe(false)
      expect(await pathsOf(project.id)).toEqual([])
      expect(await exists('projects', project.id)).toBe(true)
    })

    it('keeps what is live or binned for less, and a live parent of a binned subtask', async () => {
      const recent = await addProject(orgId, admin, [])
      await bin(recent.task, 29.99)
      const file = await addFile(project, project.subtask)
      await bin(project.subtask, 31)
      expect(await empty()).toEqual([`${orgId}/${project.id}/${project.subtask}/${file}`])
      expect(await exists('tasks', project.subtask)).toBe(false)
      expect(await exists('tasks', project.task)).toBe(true)
      expect(await pathsOf(project.id)).toHaveLength(1)
      for (const id of [recent.task, recent.subtask]) expect(await exists('tasks', id)).toBe(true)
    })

    it('deletes the rows when files cannot be removed, and tries those again', async () => {
      const paths = await pathsOf(project.id)
      await bin(project.task, 31)
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      await empty(() => Promise.reject(new Error('storage is down')))
      expect(log).toHaveBeenCalled()
      log.mockRestore()
      expect(await exists('tasks', project.task)).toBe(false)
      expect(await recorded(orgId)).toEqual(paths)

      expect(await empty()).toEqual(paths)
      expect(await recorded(orgId)).toEqual([])
      expect(await empty()).toEqual([])
    })

    it('leaves a task that is restored while it waits', async () => {
      await bin(project.task, 31)
      let emptied: Promise<string[]> | undefined
      await sql.begin(async (tx) => {
        const [row] = await tx`select lock_org(${orgId}), pg_backend_pid() as pid`
        emptied = empty()
        await vi.waitFor(async () => {
          const waiting = await sql`select from pg_stat_activity
            where ${row!.pid} = any (pg_blocking_pids(pid))`
          expect(waiting).toHaveLength(1)
        })
        await tx`update tasks set deleted_at = null where id = ${project.task}`
      })
      expect(await emptied).toEqual([])
      expect(await exists('tasks', project.task)).toBe(true)
      expect(await pathsOf(project.id)).toHaveLength(1)
    })
  })

  it('ageProjects stops syncing history and notifications after 90 days, and keeps them', async () => {
    const below = { org_id: orgId, project_id: project.id, task_id: project.task }
    const event = (days: number) =>
      insertRow('task_events', { ...below, field: 'title', at: ago(days) })
    const note = (days: number) =>
      insertRow('notifications', {
        ...{ ...below, user_id: admin.id, type: 'assigned', created_at: ago(days) },
      })
    const old = [await event(90.01), await note(90.01)]
    const recent = [await event(89.99), await note(89.99)]
    await ageProjects(sql, now)
    const synced = async (ids: string[]) => {
      const rows = await sql`select id, synced from task_events where id in ${sql(ids)}
        union all select id, synced from notifications where id in ${sql(ids)}`
      return rows.map((row) => row.synced)
    }
    expect(await synced(old)).toEqual([false, false])
    expect(await synced(recent)).toEqual([true, true])
  })
})

describe('startDaily', () => {
  it('runs at once and then daily, also after a failure, until it is stopped', async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const job = vi.fn(() => Promise.reject(new Error('down')))
      const stop = startDaily('Testing', job)
      expect(job).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(DAY)
      expect(job).toHaveBeenCalledTimes(2)
      expect(log).toHaveBeenCalledTimes(2)
      stop()
      await vi.advanceTimersByTimeAsync(2 * DAY)
      expect(job).toHaveBeenCalledTimes(2)
    } finally {
      log.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('removeFiles', () => {
  const BUCKET = 'task-files'
  const headers = { apikey: secretKey }
  let ownBucket = false
  beforeAll(async () => {
    // Its migration belongs to a later task. Until then the test brings its own.
    const rows = await sql`insert into storage.buckets (id, name, public)
      values (${BUCKET}, ${BUCKET}, false) on conflict do nothing returning id`
    ownBucket = rows.length === 1
  })
  afterAll(async () => {
    if (!ownBucket) return
    // A failed test can leave a file, and only an empty bucket can be deleted.
    const left = await sql`select name from storage.objects where bucket_id = ${BUCKET}`
    await createFileRemover(supabaseUrl, secretKey)(left.map((row) => row.name as string))
    const res = await fetch(`${supabaseUrl}/storage/v1/bucket/${BUCKET}`, { method: 'DELETE', headers })
    expect(res.status).toBe(200)
  })

  const newPath = () => [1, 2, 3, 4].map(() => randomUUID()).join('/')
  const upload = async (path: string) => {
    const res = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${path}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'text/plain' },
      body: 'file',
    })
    expect(res.status).toBe(200)
  }
  const stored = async (path: string) =>
    (await sql`select from storage.objects where bucket_id = ${BUCKET} and name = ${path}`).length === 1

  it('removes these files from storage, and passes over one that is not there', async () => {
    const [gone, also, kept] = [newPath(), newPath(), newPath()]
    for (const path of [gone, also, kept]) await upload(path)
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await createFileRemover(supabaseUrl, secretKey)([gone, newPath(), also])
    // Counts only, no paths.
    expect(log.mock.calls).toEqual([['Storage removed 2 of 3 files.']])
    log.mockRestore()
    expect(await stored(gone)).toBe(false)
    expect(await stored(also)).toBe(false)
    expect(await stored(kept)).toBe(true)
    await createFileRemover(supabaseUrl, secretKey)([kept])
  })

  it('fails without naming the key when storage refuses', async () => {
    const path = newPath()
    await upload(path)
    const wrong = 'sb_secret_wrong'
    const error = await createFileRemover(supabaseUrl, wrong)([path]).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(String(error)).not.toContain(wrong)
    expect(await stored(path)).toBe(true)
    await createFileRemover(supabaseUrl, secretKey)([path])
  })

  it('asks for at most 1,000 at a time, and for nothing when there is nothing', async () => {
    const batches: number[] = []
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { prefixes } = JSON.parse(init!.body as string) as { prefixes: string[] }
      batches.push(prefixes.length)
      // A redirect would take the key along to wherever it points.
      expect(init!.redirect).toBe('error')
      return Response.json(prefixes)
    })
    try {
      const removeFiles = createFileRemover(supabaseUrl, secretKey)
      await removeFiles([])
      expect(batches).toEqual([])
      await removeFiles(Array.from({ length: 2001 }, newPath))
      expect(batches).toEqual([1000, 1000, 1])
    } finally {
      fetcher.mockRestore()
    }
  })
})
