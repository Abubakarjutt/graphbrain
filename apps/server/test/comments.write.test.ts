import { randomUUID } from 'node:crypto'
import type { RejectionCode, WriteOp } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addMember, testApp, type Person } from './helpers/app'
import { attempt, DENIED } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { addProject, type TestProject } from './helpers/projects'

/*
 * The write API for comments and for marking notifications read: sections 4, 7 and 9 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md. Who may do what is checked
 * for everybody in projects.matrix.test.ts; here are the rules, and what is stored.
 */

afterAll(() => sql.end())

const { call } = testApp()
const send = (by: { token: string }, ops: unknown[]) =>
  call(
    ...(['POST', '/sync/transactions', by.token] as const),
    { clientTxId: randomUUID(), ops },
    { 'x-client-schema': '1' },
  )
const patch = (id: string, data: Record<string, unknown>, table = 'comments'): WriteOp => ({
  ...{ op: 'PATCH', table, id, data },
})
const remove = (id: string, table = 'comments'): WriteOp => ({ op: 'DELETE', table, id })

const applied = { status: 200, body: { applied: true } }
const rejected = (code: RejectionCode) => ({ status: 200, body: { applied: false, code } })

let orgId: string
let admin: Person // on no project
let manager: Person
let member: Person
let guest: Person
let stranger: Person // on no project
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
})

// The manager made the task, which is the member's, and commented on it.
let project: TestProject
beforeEach(async () => {
  project = await addProject(
    ...([orgId, manager] as const),
    [[manager, 'manager'], [member], [guest], [deactivated]],
    member,
  )
})

const newComment = (by: Person, data: Record<string, unknown> = {}, id: string = randomUUID()): WriteOp => ({
  ...{ op: 'PUT', table: 'comments', id },
  data: {
    ...{ org_id: orgId, project_id: project.id, task_id: project.task, body: 'Hi' },
    ...{ author_membership_id: by.membershipId, ...data },
  },
})
const comment = async (id: string) => (await sql`select * from comments where id = ${id}`)[0]
/** A comment that is already there. */
async function commented(by: Person, data: Record<string, unknown> = {}) {
  const op = newComment(by, data)
  expect(await send(by, [op])).toEqual(applied)
  return op.id
}
const idsOf = (...people: Person[]) => people.map((one) => one.membershipId)
const bin = () => sql`update tasks set deleted_at = now() where id = ${project.task}`
/** Who was told about this comment, as `mention` or `comment`. */
const told = async (id: string) => {
  const rows = await sql`select type, user_id from notifications where comment_id = ${id}`
  const names = new Map(
    Object.entries({ admin, manager, member, guest, stranger, deactivated }).map(([name, one]) => [one.id, name]),
  )
  return rows.map((row) => `${row.type} ${names.get(row.user_id)}`).sort()
}

describe('adding a comment', () => {
  it('stores it and tells the people of the task', async () => {
    const op = newComment(guest)
    expect(await send(guest, [op])).toEqual(applied)
    expect(await comment(op.id)).toMatchObject({
      ...{ org_id: orgId, project_id: project.id, task_id: project.task, body: 'Hi', mentions: [] },
      ...{ author_membership_id: guest.membershipId, edited_at: null, deleted_at: null },
    })
    expect(await told(op.id)).toEqual(['comment manager', 'comment member'])
  })

  it('keeps only mentions of active people on the project, each once', async () => {
    const mentions = [
      ...idsOf(member, member, guest, admin, stranger, deactivated),
      ...[randomUUID(), 'x', 7, null, manager.membershipId.toUpperCase()],
    ]
    const kept = idsOf(member, guest, manager)
    // A device sends the column as it keeps it: as text.
    for (const sent of [mentions, JSON.stringify(mentions)]) {
      const id = await commented(guest, { mentions: sent })
      expect((await comment(id))!.mentions).toEqual(kept)
      expect(await told(id)).toEqual(['mention manager', 'mention member'])
    }
  })

  it('needs a live task of the project', async () => {
    const other = await addProject(orgId, manager, [[manager, 'manager'], [member]])
    for (const data of [
      ...[{ task_id: other.task }, { task_id: randomUUID() }, { project_id: other.id }],
      { org_id: randomUUID() },
    ]) {
      expect(await send(member, [newComment(member, data)]), JSON.stringify(data)).toEqual(
        rejected('not_found'),
      )
    }
    await bin()
    for (const by of [member, manager, admin]) {
      expect(await send(by, [newComment(by)])).toEqual(rejected('not_found'))
    }
  })

  it('cannot be done in the name of somebody else', async () => {
    for (const by of [manager, admin]) {
      expect(await send(by, [newComment(member)])).toEqual(rejected('forbidden'))
    }
  })

  it('refuses bad details, and fields only the server writes', async () => {
    const id = await commented(member)
    const bad = [
      ...[{ body: '' }, { body: ' \n' }, { body: null }, { body: 5 }, { body: 'x'.repeat(100_001) }],
      ...[{ body: 'a\0b' }, { mentions: null }, { mentions: '{}' }, { mentions: 'x' }, { mentions: {} }],
    ]
    for (const data of bad) {
      const label = JSON.stringify(data).slice(0, 80)
      expect(await send(member, [newComment(member, data)]), label).toEqual(rejected('invalid'))
      expect(await send(member, [patch(id, data)]), label).toEqual(rejected('invalid'))
    }
    for (const op of [newComment(member, { likes: 1 }), patch(id, { likes: 1 })]) {
      expect(await send(member, [op])).toEqual(rejected('unknown_field'))
    }
    expect(await comment(id)).toMatchObject({ body: 'Hi', edited_at: null })
  })
})

describe('editing a comment', () => {
  it('is for its author, and the server says when', async () => {
    const id = await commented(member)
    for (const by of [manager, admin, guest]) {
      expect(await send(by, [patch(id, { body: 'New' })])).toEqual(rejected('forbidden'))
    }
    const change = patch(id, { body: 'New', edited_at: '2020-01-01T00:00:00Z' })
    expect(await send(member, [change])).toEqual(applied)
    const { body, edited_at } = (await comment(id))!
    expect(body).toBe('New')
    expect(Math.abs((edited_at as Date).getTime() - Date.now())).toBeLessThan(60_000)
  })

  it('changes nothing when it says what is there already', async () => {
    const id = await commented(member, { mentions: idsOf(guest) })
    const before = await comment(id)
    for (const op of [
      patch(id, { body: 'Hi', mentions: idsOf(guest), edited_at: '2020-01-01T00:00:00Z' }),
      newComment(member, { mentions: idsOf(guest) }, id),
      patch(id, { deleted_at: null }),
    ]) {
      expect(await send(member, [op])).toEqual(applied)
      expect(await comment(id)).toEqual(before)
    }
  })

  it('tells only whom it newly mentions', async () => {
    const id = await commented(member)
    expect(await send(member, [patch(id, { mentions: idsOf(guest) })])).toEqual(applied)
    // The text is the same.
    expect(await comment(id)).toMatchObject({ mentions: idsOf(guest), edited_at: null })
    const more = { body: 'And you', mentions: idsOf(guest, manager, stranger) }
    expect(await send(member, [patch(id, more)])).toEqual(applied)
    expect((await comment(id))!.mentions).toEqual(idsOf(guest, manager))
    expect(await told(id)).toEqual(['comment manager', 'mention guest', 'mention manager'])
  })

  it('tells each person once that it mentions them', async () => {
    const id = await commented(member, { mentions: idsOf(guest) })
    for (const mentions of [[], idsOf(guest), idsOf(manager), idsOf(guest, manager), [], idsOf(manager)]) {
      expect(await send(member, [patch(id, { mentions })])).toEqual(applied)
      expect((await comment(id))!.mentions).toEqual(mentions)
    }
    expect(await told(id)).toEqual(['comment manager', 'mention guest', 'mention manager'])
    // Another comment is another matter.
    expect(await told(await commented(member, { mentions: idsOf(guest) }))).toContain('mention guest')
  })

  it('does not move it or give it to somebody', async () => {
    const id = await commented(member)
    for (const data of [
      ...[{ task_id: project.subtask }, { author_membership_id: guest.membershipId }],
      ...[{ org_id: randomUUID() }, { project_id: randomUUID() }],
    ]) {
      expect(await send(member, [patch(id, data)])).toEqual(rejected('invalid'))
    }
  })

  it('is over once the author has left the project, or the task is in the bin', async () => {
    const id = await commented(member)
    await sql`delete from project_members
      where project_id = ${project.id} and membership_id = ${member.membershipId}`
    expect(await send(member, [patch(id, { body: 'New' })])).toEqual(rejected('not_found'))
    const theirs = await commented(guest)
    await bin()
    for (const op of [patch(theirs, { body: 'New' }), remove(theirs)]) {
      expect(await send(guest, [op])).toEqual(rejected('not_found'))
      expect(await send(manager, [op])).toEqual(rejected('not_found'))
    }
    expect(await comment(theirs)).toMatchObject({ body: 'Hi', deleted_at: null })
  })
})

describe('deleting a comment', () => {
  it('leaves a row without text or mentions, for its author, managers and admins', async () => {
    const mentions = idsOf(guest)
    for (const by of [member, manager, admin]) {
      for (const op of [
        remove,
        // As a device writes it that keeps the row.
        (id: string) => patch(id, { deleted_at: '2020-01-01T00:00:00Z', body: '', mentions: '[]' }),
        (id: string) => patch(id, { deleted_at: '2020-01-01T00:00:00Z' }),
      ]) {
        const id = await commented(member, { mentions })
        expect(await send(guest, [op(id)])).toEqual(rejected('forbidden'))
        expect((await comment(id))!.body).toBe('Hi')
        expect(await send(by, [op(id)])).toEqual(applied)
        const row = (await comment(id))!
        expect(row).toMatchObject({ body: '', mentions: [], edited_at: null })
        expect(Math.abs((row.deleted_at as Date).getTime() - Date.now())).toBeLessThan(60_000)
      }
    }
  })

  it('is final', async () => {
    const id = await commented(member)
    expect(await send(manager, [remove(id)])).toEqual(applied)
    const before = await comment(id)
    // Two people deleted it: the first moment stays.
    for (const by of [member, admin]) expect(await send(by, [remove(id)])).toEqual(applied)
    for (const data of [{ body: 'New' }, { deleted_at: null }, { deleted_at: null, body: 'New' }]) {
      expect(await send(member, [patch(id, data)])).toEqual(rejected('not_found'))
    }
    expect(await send(member, [newComment(member, {}, id)])).toEqual(rejected('not_found'))
    expect(await comment(id)).toEqual(before)
    expect(await send(member, [remove(randomUUID())])).toEqual(rejected('not_found'))
  })
})

describe('a refused comment', () => {
  it('is recorded for its author with the company and what they wrote', async () => {
    const id = await commented(member)
    for (const op of [patch(id, { body: 'Not mine' }), remove(id)]) {
      expect(await send(guest, [op])).toEqual(rejected('forbidden'))
      const [row] = await sql`select org_id, payload from write_rejections
        where user_id = ${guest.id} order by created_at desc limit 1`
      expect(row).toMatchObject({ org_id: orgId, payload: { ops: [JSON.parse(JSON.stringify(op))] } })
    }
  })
})

describe('row-level security', () => {
  it('lets nobody comment, edit or delete below a task in the bin', async () => {
    const id = await commented(member)
    const { data } = newComment(member)
    const insert = () => attempt(member.id, (tx) => tx`insert into comments ${tx({ ...data, id: randomUUID() } as never)}`)
    const edit = (by: Person) =>
      attempt(by.id, (tx) => tx`update comments set body = '', deleted_at = now() where id = ${id}`)
    expect([await insert(), await edit(member), await edit(manager)]).toEqual([1, 1, 1])
    await bin()
    expect([await insert(), await edit(member), await edit(manager)]).toEqual([DENIED, 0, 0])
  })
})

describe('a notification', () => {
  const mine = async (person: Person) =>
    (await sql`select * from notifications
      where project_id = ${project.id} and user_id = ${person.id} and type = 'assigned'`)[0]!

  it('is marked read and unread by the person told', async () => {
    const { id } = await mine(member)
    const at = '2026-12-27T10:00:00.000Z'
    for (const read_at of [at, null]) {
      expect(await send(member, [patch(id, { read_at }, 'notifications')])).toEqual(applied)
      expect((await mine(member)).read_at).toEqual(read_at && new Date(read_at))
    }
  })

  it('is nobody else’s to touch, and nothing else in it changes', async () => {
    const before = await mine(member)
    const read = patch(before.id, { read_at: '2026-12-27T10:00:00Z' }, 'notifications')
    for (const by of [manager, admin, guest]) {
      expect(await send(by, [read])).toEqual(applied) // and nothing happened, see below
    }
    for (const data of [{ emailed_at: null }, { type: 'added' }, { user_id: guest.id }]) {
      expect(await send(member, [patch(before.id, data, 'notifications')])).toEqual(
        rejected('unknown_field'),
      )
    }
    expect(await send(member, [patch(before.id, { read_at: 'x' }, 'notifications')])).toEqual(
      rejected('invalid'),
    )
    const put = { op: 'PUT', table: 'notifications', id: randomUUID(), data: { org_id: orgId } }
    for (const op of [put, remove(before.id, 'notifications')]) {
      expect(await send(member, [op])).toEqual(rejected('forbidden'))
    }
    expect(await mine(member)).toEqual(before)
  })

  it('that is out of sight does not keep others from being marked', async () => {
    const { id } = await mine(member)
    const [other] = await sql`insert into notifications (org_id, user_id, project_id, type)
      select org_id, user_id, ${(await addProject(orgId, manager, [[manager, 'manager'], [member]])).id}, 'added'
      from notifications where id = ${id} returning id`
    await sql`delete from project_members
      where project_id = ${project.id} and membership_id = ${member.membershipId}`
    const all = [id, randomUUID(), other!.id as string]
    const read = all.map((one) => patch(one, { read_at: '2026-12-27T10:00:00Z' }, 'notifications'))
    expect(await send(member, read)).toEqual(applied)
    const marked = await sql`select id from notifications where id = any (${all}::uuid[]) and read_at is not null`
    expect(marked).toEqual([{ id: other!.id }])
  })
})
