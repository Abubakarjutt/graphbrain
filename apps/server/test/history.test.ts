import { randomUUID } from 'node:crypto'
import { everTyped, historyRow, loadDescription, plainText, snapshotOf } from '@graphbrain/description'
import type { Role } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { compactTask } from '../src/jobs/compactUpdates'
import { addMember, testApp, type Person } from './helpers/app'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { hangingRows, openWith, rowsOf, store, type Place } from './helpers/descriptions'
import { addProject, HISTORY_TABLES } from './helpers/projects'

/*
 * Who sees earlier versions of a description, and removing them: sections 7 and 11 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md.
 */

afterAll(() => sql.end())

const HOUR = 3_600_000
const now = new Date()
const later = new Date(now.getTime() + 24 * HOUR)
const before = (at: Date) => new Date(at.getTime() - 2 * HOUR)

const { call } = testApp()
type Who = Role | 'manager' | 'elsewhere' | 'removed' | 'deactivated' | 'outsider'
const people = {} as Record<Who, Person>
let orgId: string
let place: Place
let otherTask: string

const historyOf = (who: Who, { taskId, org = orgId, version = '' } = {} as Options) =>
  call('GET', `/orgs/${org}/tasks/${taskId ?? place.taskId}/history${version && `/${version}`}`, people[who].token)
type Options = { taskId?: string; org?: string; version?: string }
const purge = (who: Who, taskId = place.taskId, org = orgId) =>
  call('DELETE', `/orgs/${org}/tasks/${taskId}/history`, people[who].token)
const forbidden = { status: 403, body: { code: 'forbidden' } }
const missing = { status: 404, body: { code: 'not_found' } }

beforeAll(async () => {
  const founder = await createUser(uniqueEmail('admin'))
  const company = await createOrg(founder.id)
  orgId = company.orgId
  people.admin = { ...founder, membershipId: company.membershipId }
  for (const role of ['hr', 'finance', 'member', 'guest'] as const) {
    people[role] = await addMember(orgId, role)
  }
  for (const who of ['manager', 'elsewhere', 'removed', 'deactivated'] as const) {
    people[who] = await addMember(orgId, 'member')
  }
  await sql`update memberships set can_manage_projects = true where id = ${people.manager.membershipId}`
  const outsider = await createUser(uniqueEmail('outsider'))
  const theirs = await createOrg(outsider.id)
  people.outsider = { ...outsider, membershipId: theirs.membershipId }
})

// "secret" was deleted before the first version, " bravo" between the two.
let ids: { first: string; second: string }
beforeEach(async () => {
  const { member, guest, manager, removed, deactivated } = people
  const project = await addProject(
    ...([orgId, manager] as const),
    [[manager, 'manager'], [member], [guest], [removed], [deactivated]],
    member,
  )
  await sql`delete from project_members
    where project_id = ${project.id} and membership_id = ${removed.membershipId}`
  await sql`update memberships set status = 'deactivated' where id = ${deactivated.membershipId}`
  await sql`delete from task_updates where project_id = ${project.id}`
  place = { orgId, projectId: project.id, taskId: project.task }
  otherTask = project.subtask

  const text = openWith([])
  await store(place, member, text.type('secret alpha bravo'), before(now))
  await store(place, manager, openWith(await rowsOf(place.taskId)).cut(0, 7), before(now))
  await compactTask(sql, place, now)
  const next = openWith(await rowsOf(place.taskId))
  await store(place, manager, next.cut(5, 6), before(later))
  await compactTask(sql, place, later)
  const rows = await sql`select id from description_versions where task_id = ${place.taskId} order by at`
  ids = { first: rows[0]!.id, second: rows[1]!.id }
  await sql`insert into description_lost_text
      (org_id, project_id, task_id, text, line, author_membership_id, at)
    values (${orgId}, ${project.id}, ${project.task}, 'zulu', 'golf zulu', ${member.membershipId}, ${now})`
})

describe('the history of a description', () => {
  it('has the versions, the newest first, and lost text', async () => {
    const { status, body } = await historyOf('member')
    expect(status).toBe(200)
    expect(body.versions).toEqual([
      ...[{ id: ids.second, at: later.toISOString(), authorMembershipIds: [people.manager.membershipId] }],
      {
        ...{ id: ids.first, at: now.toISOString() },
        authorMembershipIds: expect.arrayContaining([people.member.membershipId, people.manager.membershipId]),
      },
    ])
    const lost = { text: 'zulu', line: 'golf zulu', at: now.toISOString() }
    expect(body.lostText).toEqual([
      { id: expect.any(String), authorMembershipId: people.member.membershipId, ...lost },
    ])
  })

  it('opens a version as it was, without what had been deleted by then', async () => {
    const { status, body } = await historyOf('member', { version: ids.first })
    expect(status).toBe(200)
    expect(Object.keys(body).sort()).toEqual(['at', 'authorMembershipIds', 'data', 'id'])
    expect(plainText(loadDescription([body.data]))).toBe('alpha bravo')
    expect(everTyped([body.data]).join()).not.toContain('secret')
    const second = await historyOf('member', { version: ids.second })
    expect(plainText(loadDescription([second.body.data]))).toBe('alpha')
  })

  it('is for whoever can read the task, but not for guests', async () => {
    for (const who of ['member', 'manager', 'admin'] as const) {
      expect((await historyOf(who)).status, who).toBe(200)
      expect((await historyOf(who, { version: ids.first })).status, who).toBe(200)
    }
    const refused = {
      ...{ guest: forbidden, deactivated: forbidden, outsider: forbidden },
      ...{ elsewhere: missing, removed: missing, hr: missing, finance: missing },
    }
    for (const [who, answer] of Object.entries(refused)) {
      for (const version of ['', ids.first]) {
        expect(await historyOf(who as Who, { version }), who).toMatchObject(answer)
      }
    }
    const { status } = await call('GET', `/orgs/${orgId}/tasks/${place.taskId}/history`)
    expect(status).toBe(401)
  })

  it('is not found through another company, task or version', async () => {
    const [own] = await sql`select org_id from memberships where id = ${people.outsider.membershipId}`
    expect(await historyOf('outsider', { org: own!.org_id })).toMatchObject(missing)
    expect(await historyOf('outsider', { org: own!.org_id, version: ids.first })).toMatchObject(missing)
    expect(await purge('outsider', place.taskId, own!.org_id)).toMatchObject(missing)
    expect(await historyOf('member', { taskId: otherTask, version: ids.first })).toMatchObject(missing)
    for (const wrong of [randomUUID(), 'x']) {
      expect(await historyOf('member', { taskId: wrong })).toMatchObject(missing)
      expect(await historyOf('member', { version: wrong })).toMatchObject(missing)
      expect(await purge('admin', wrong)).toMatchObject(missing)
    }
    expect(await historyOf('member', { org: 'x' })).toMatchObject(forbidden)
  })

  it('is empty for a task without a description', async () => {
    const { body } = await historyOf('member', { taskId: otherTask })
    expect(body).toEqual({ versions: [], lostText: [] })
  })

  it('goes with the task', async () => {
    await sql`delete from tasks where id = ${place.taskId}`
    for (const table of HISTORY_TABLES) {
      const rows = await sql`select from ${sql(table)} where task_id = ${place.taskId}`
      expect(rows, table).toHaveLength(0)
    }
  })
})

describe('purging it', () => {
  /** Everything the server has of the description, as text people typed. */
  const kept = async () => {
    const rows = await sql<{ data: string }[]>`
      select data from task_updates where task_id = ${place.taskId}
      union all select data from description_history where task_id = ${place.taskId}`
    return everTyped(rows.map((row) => row.data)).join('|')
  }
  const shown = async () => plainText(loadDescription(await rowsOf(place.taskId)))

  it('is for admins only', async () => {
    for (const who of ['member', 'manager', 'hr', 'finance', 'guest', 'deactivated', 'outsider'] as const) {
      expect(await purge(who), who).toMatchObject(forbidden)
    }
    expect((await historyOf('member')).body.versions).toHaveLength(2)
  })

  it('leaves the text of now and nothing else, also of rows that were not compacted yet', async () => {
    const text = openWith(await rowsOf(place.taskId))
    await store(place, people.member, text.type(' password hello'), later)
    await store(place, people.member, text.cut(5, 9), later)
    expect(await kept()).toMatch(/secret.*bravo/)
    expect(await kept()).toContain('password')

    const events = () => sql`select from task_events where task_id = ${place.taskId}`
    const count = (await events()).length
    expect((await purge('admin')).status).toBe(204)
    expect(await shown()).toBe('alpha hello')
    for (const gone of ['secret', 'bravo', 'password']) expect(await kept()).not.toContain(gone)
    expect((await historyOf('member')).body).toEqual({ versions: [], lostText: [] })
    expect(await historyOf('member', { version: ids.first })).toMatchObject(missing)
    expect(await events()).toHaveLength(count) // it is no edit
    expect((await purge('admin')).status).toBe(204)
    expect(await shown()).toBe('alpha hello')
  })

  it('works for a long description, and nobody gets the client id of somebody else', async () => {
    const text = openWith(await rowsOf(place.taskId))
    for (let n = 0; n < 3; n++) {
      await store(place, people.member, text.type('x'.repeat(200_000)), later)
    }
    expect((await purge('admin')).status).toBe(204)
    expect(await shown()).toHaveLength(600_005)
    const send = (by: Person, data: string) =>
      call(
        ...(['POST', '/sync/transactions', by.token] as const),
        {
          clientTxId: randomUUID(),
          ops: [
            {
              ...{ op: 'PUT', table: 'task_updates', id: randomUUID() },
              data: {
                ...{ org_id: orgId, project_id: place.projectId, task_id: place.taskId, data },
                author_membership_id: by.membershipId,
              },
            },
          ],
        },
        { 'x-client-schema': '1' },
      )
    const next = text.type('!')
    expect((await send(people.manager, next)).body).toEqual({ applied: false, code: 'invalid' })
    expect((await send(people.member, next)).body).toEqual({ applied: true })
    await compactTask(sql, place, new Date(later.getTime() + 24 * HOUR))
    expect((await shown()).endsWith('x!')).toBe(true)
    expect((await historyOf('member')).body.versions).toHaveLength(1)
  })

  it('does nothing to a task without a description', async () => {
    expect((await purge('admin', otherTask)).status).toBe(204)
    expect(await rowsOf(otherTask)).toEqual([])
  })

  it('leaves everything when the history cannot be read', async () => {
    await sql`update description_history set data = 'BBB=' where task_id = ${place.taskId}`
    expect((await purge('admin')).status).toBe(500)
    expect(await shown()).toBe('alpha')
    expect((await historyOf('member')).body.versions).toHaveLength(2)
  })

  it('and opening a version fail rather than leave text out', async () => {
    const spot = { ...place, taskId: otherTask }
    const { all } = hangingRows()
    for (const row of all) await store(spot, people.member, row, before(now))
    expect((await purge('admin', otherTask)).status).toBe(500)
    expect(await rowsOf(otherTask)).toHaveLength(all.length)
    expect(plainText(loadDescription(await rowsOf(otherTask)))).toBe('Start. !Important.')

    const history = historyRow(all)
    await sql`insert into description_history (task_id, org_id, project_id, data)
      values (${otherTask}, ${orgId}, ${place.projectId}, ${history})`
    const [version] = await sql`insert into description_versions
        (org_id, project_id, task_id, snapshot, author_membership_ids, at)
      values (${orgId}, ${place.projectId}, ${otherTask}, ${Buffer.from(snapshotOf(history))},
        '{}', ${now}) returning id`
    expect((await historyOf('member', { taskId: otherTask, version: version!.id })).status).toBe(500)
  })
})
