import { randomUUID } from 'node:crypto'
import { decodeRow, encodeRow, keepFormatting, loadDescription, plainText, textOf } from '@graphbrain/description'
import type { RejectionCode, WriteOp } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { addMember, testApp, type Person } from './helpers/app'
import { attempt, DENIED } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { addProject, addProjectMember, insertRow, type TestProject } from './helpers/projects'

/*
 * The write API for descriptions: sections 4, 6, 7 and 9 of
 * docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md. Who may write in one is
 * checked for everybody in projects.matrix.test.ts.
 */

afterAll(() => sql.end())

const { call } = testApp()
const send = (by: { token: string }, ops: unknown[]) =>
  call(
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
  deactivated = await addMember(orgId, 'member', 'deactivated')
})

// The manager made the task, which is the member's.
let project: TestProject
beforeEach(async () => {
  project = await addProject(
    ...([orgId, manager] as const),
    [[manager, 'manager'], [member], [guest], [deactivated]],
    member,
  )
  await sql`delete from task_updates where project_id = ${project.id}`
})

const rowsOf = async (task = project.task) =>
  (await sql`select data from task_updates where task_id = ${task} order by created_at`).map(
    (row) => row.data as string,
  )
const described = async () => plainText(loadDescription(await rowsOf()))
const give = (person: Person | null) =>
  sql`update tasks set assignee_membership_id = ${person?.membershipId ?? null} where id = ${project.task}`

const newRow = (by: Person, data: unknown, more: Record<string, unknown> = {}): WriteOp => ({
  ...{ op: 'PUT', table: 'task_updates', id: randomUUID() },
  data: {
    ...{ org_id: orgId, project_id: project.id, task_id: project.task, data },
    ...{ author_membership_id: by.membershipId, ...more },
  },
})

/** Somebody's open description: every edit gives the operation to send. */
async function open(by: Person) {
  const doc = new Y.Doc()
  const text = keepFormatting(textOf(doc))
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(loadDescription(await rowsOf())), 'row')
  let last = ''
  doc.on('update', (update: Uint8Array) => (last = encodeRow(update)))
  const edit = (change: (text: Y.Text) => void) => {
    doc.transact(() => change(text))
    return newRow(by, last)
  }
  return {
    type: (words: string, at = text.length) => edit((t) => t.insert(at, words)),
    cut: (at: number, length: number) => edit((t) => t.delete(at, length)),
    mention: (...people: { membershipId: string }[]) =>
      edit((t) => people.forEach((one) => t.insertEmbed(t.length, { m: one.membershipId, n: 'X' }))),
  }
}

const one = () => open(member)

describe('writing in a description', () => {
  it('stores what each person wrote, and the text is there', async () => {
    const [hers, his] = [await one(), await open(manager)]
    expect(await send(member, [hers.type('Hello'), hers.type(' world')])).toEqual(applied)
    expect(await send(manager, [his.type('Note. ')])).toEqual(applied)
    expect(await send(member, [hers.cut(0, 5)])).toEqual(applied)
    expect((await described()).replace('Note. ', '')).toBe(' world')
    const authors = await sql`select author_membership_id as id from task_updates
      where task_id = ${project.task} order by created_at`
    expect(new Set(authors.map((row) => row.id))).toEqual(
      new Set([member.membershipId, manager.membershipId]),
    )
  })

  it('takes a row that is there already once, and never changes one', async () => {
    const text = await one()
    const op = text.type('Hello')
    expect(await send(member, [op])).toEqual(applied)
    expect(await send(member, [op])).toEqual(applied)
    expect(await rowsOf()).toHaveLength(1)
    const other = { ...text.type('More'), id: op.id }
    expect(await send(member, [other])).toEqual(rejected('invalid'))
    for (const kind of ['PATCH', 'DELETE']) {
      expect(await send(member, [{ ...op, op: kind }])).toEqual(rejected('forbidden'))
    }
    expect(await described()).toBe('Hello')
  })

  it('refuses what is no update, too large, or not theirs to say', async () => {
    const text = await one()
    const { data } = text.type('Hello')
    const tooLarge = (await one()).type('x'.repeat(262_144))
    const cases: [WriteOp, RejectionCode][] = [
      ...['', 'hello', `${data!.data}!`, ` ${data!.data}`, null, 5].map(
        (wrong): [WriteOp, RejectionCode] => [newRow(member, wrong), 'invalid'],
      ),
      [tooLarge, 'invalid'],
      [newRow(member, data!.data, { author_membership_id: manager.membershipId }), 'forbidden'],
      [newRow(member, data!.data, { org_id: randomUUID() }), 'not_found'],
      [newRow(member, data!.data, { project_id: randomUUID() }), 'not_found'],
      [newRow(member, data!.data, { task_id: randomUUID() }), 'not_found'],
      [newRow(member, data!.data, { seen: true }), 'unknown_field'],
    ]
    for (const [op, code] of cases) {
      const label = JSON.stringify(op.data).slice(0, 200)
      expect(await send(member, [op]), label).toEqual(rejected(code))
    }
    expect(await rowsOf()).toEqual([])
    // As large as it may be.
    expect(await send(member, [(await one()).type('x'.repeat(262_000))])).toEqual(applied)
  })

  it('refuses what would stop everybody else, and the next person writes on', async () => {
    const mine = await one()
    expect(await send(member, [mine.type('Hello')])).toEqual(applied)
    const [first] = await rowsOf()
    const { client } = Y.decodeUpdate(decodeRow(first!)).structs[0]!.id
    // Text where the server has some already, under the number of the member's device.
    const again = new Y.Doc()
    again.clientID = client
    again.getText('lines').insert(0, 'Something longer')
    const over = encodeRow(Y.encodeStateAsUpdate(again))
    expect(await send(member, [newRow(member, over)])).toEqual(rejected('invalid'))
    // What only that device can have written, from somebody else.
    const forged = mine.type(' there').data!.data
    expect(await send(manager, [newRow(manager, forged)])).toEqual(rejected('invalid'))
    const copies = new Y.Doc()
    copies.getMap('copies').set('1.0', null)
    const senseless = encodeRow(Y.encodeStateAsUpdate(copies))
    expect(await send(member, [newRow(member, senseless)])).toEqual(rejected('invalid'))

    expect(await send(manager, [(await open(manager)).type('!')])).toEqual(applied)
    expect(await send(member, [newRow(member, forged)])).toEqual(applied)
    expect((await described()).replace('!', '')).toBe('Hello there')
  })

  it('stores a row that is sent again under another id once', async () => {
    const op = (await one()).mention(guest)
    expect(await send(member, [op])).toEqual(applied)
    expect(await send(member, [{ ...op, id: randomUUID() }])).toEqual(applied)
    expect(await rowsOf()).toHaveLength(1)
  })

  it('goes on when a row was stored that cannot be read', async () => {
    await insertRow('task_updates', {
      ...{ org_id: orgId, project_id: project.id, task_id: project.task, data: 'BBB=' },
      author_membership_id: manager.membershipId,
    })
    expect(await send(member, [(await one()).type('Hello')])).toEqual(applied)
    expect(await described()).toBe('Hello')
  })

  it('is over when the task is in the bin, for managers too', async () => {
    const op = (await one()).type('Hello')
    await sql`update tasks set deleted_at = now() where id = ${project.task}`
    expect(await send(member, [op])).toEqual(rejected('not_found'))
    const theirs = newRow(manager, op.data!.data)
    expect(await send(manager, [theirs])).toEqual(rejected('not_found'))
  })
})

describe('after a refused row', () => {
  it('somebody who lost the task has it recorded with what they wrote', async () => {
    const text = await one()
    expect(await send(member, [text.type('Hello')])).toEqual(applied)
    const late = text.type(' world')
    await give(guest)
    expect(await send(member, [late])).toEqual(rejected('forbidden'))
    const [row] = await sql`select org_id, reason_code, payload from write_rejections
      where user_id = ${member.id} order by created_at desc limit 1`
    expect(row).toMatchObject({
      ...{ org_id: orgId, reason_code: 'forbidden' },
      payload: { ops: [{ id: late.id, data: { data: late.data!.data } }] },
    })
    expect(await described()).toBe('Hello')
  })

  it('refuses the rows that build on it, in later requests too, and nobody else’s', async () => {
    const text = await one()
    expect(await send(member, [text.type('Hello')])).toEqual(applied)
    const others = await open(manager)
    await give(guest)
    expect(await send(member, [text.type(' world')])).toEqual(rejected('forbidden'))
    await give(member)
    // Typed elsewhere, but after it on the same device; and deleting what was refused.
    for (const op of [text.type('Oh. ', 0), text.cut(9, 3)]) {
      expect(await send(member, [op])).toEqual(rejected('earlier_refused'))
    }
    expect(await send(manager, [others.type('!')])).toEqual(applied)
    expect(await described()).toBe('Hello!')
    // Opened again from what the server has, the description can be written in.
    expect(await send(member, [(await one()).type('?')])).toEqual(applied)
    expect(await described()).toBe('Hello!?')
  })

  it('refuses the whole transaction, and says why to its author', async () => {
    const text = await one()
    text.type('Never sent')
    const title = { op: 'PATCH', table: 'tasks', id: project.task, data: { title: 'New' } }
    expect(await send(member, [title, text.type('!')])).toEqual(rejected('earlier_refused'))
    const [task] = await sql`select title from tasks where id = ${project.task}`
    expect(task!.title).toBe('Fix login')
    const [row] = await sql`select message from write_rejections
      where user_id = ${member.id} order by created_at desc limit 1`
    expect(row!.message).toMatch(/earlier change/)
  })
})

describe('a mention in a description', () => {
  const known = async () =>
    (await sql`select description_mentions as ids from tasks where id = ${project.task}`)[0]!.ids
  const told = async (person: Person) =>
    (await sql`select actor_membership_id from notifications
      where task_id = ${project.task} and user_id = ${person.id} and type = 'mention'`).map(
      (row) => row.actor_membership_id,
    )

  it('tells active people on the project, and only them', async () => {
    const stranger = await addMember(orgId, 'member')
    const all = [manager, guest, admin, stranger, deactivated, { membershipId: randomUUID() }, { membershipId: 'x' }]
    expect(await send(member, [(await one()).mention(...all)])).toEqual(applied)
    expect(await known()).toEqual([manager.membershipId, guest.membershipId])
    for (const person of [manager, guest]) expect(await told(person)).toEqual([member.membershipId])
    for (const person of [admin, stranger, deactivated]) expect(await told(person)).toEqual([])
  })

  it('tells each person once, however often it is taken out and made again', async () => {
    const text = await one()
    expect(await send(member, [text.mention(guest)])).toEqual(applied)
    expect(await send(member, [text.cut(0, 1)])).toEqual(applied)
    expect(await known()).toEqual([guest.membershipId])
    expect(await send(member, [text.mention(guest), text.mention(guest, manager)])).toEqual(applied)
    expect(await send(manager, [(await open(manager)).mention(guest)])).toEqual(applied)
    expect(await known()).toEqual([guest.membershipId, manager.membershipId])
    expect(await told(guest)).toEqual([member.membershipId])
    expect(await told(manager)).toEqual([member.membershipId])
  })

  it('of somebody who joins later, or of oneself, does not count as told', async () => {
    const newcomer = await addMember(orgId, 'member')
    expect(await send(member, [(await one()).mention(newcomer, member)])).toEqual(applied)
    expect(await known()).toEqual([])
    await addProjectMember(orgId, project.id, newcomer)
    expect(await send(manager, [(await open(manager)).mention(newcomer, member)])).toEqual(applied)
    for (const person of [newcomer, member]) expect(await told(person)).toEqual([manager.membershipId])
  })

  it('works for the author of a task that is nobody’s', async () => {
    const id = await insertRow('tasks', {
      ...{ org_id: orgId, project_id: project.id, title: 'Mine', status_id: project.todo },
      ...{ position: 'Z', created_by_membership_id: guest.membershipId },
    })
    const { data } = (await open(guest)).mention(manager)
    expect(await send(guest, [newRow(guest, data!.data, { task_id: id })])).toEqual(applied)
    const [task] = await sql`select description_mentions as ids from tasks where id = ${id}`
    expect(task!.ids).toEqual([manager.membershipId])
  })

  it('takes nobody out, not even for the server', async () => {
    expect(await send(member, [(await one()).mention(guest)])).toEqual(applied)
    const set = (ids: string[]) =>
      sql`update tasks set description_mentions = ${sql.json(ids)} where id = ${project.task}`
    for (const ids of [[], [manager.membershipId]]) {
      await expect(set(ids)).rejects.toMatchObject({ code: 'P0001', message: 'invalid' })
    }
    await set([manager.membershipId, guest.membershipId])
  })

  it('tells nobody more once 1,000 people were told, and the text is stored', async () => {
    const told999 = Array.from({ length: 999 }, () => randomUUID())
    await sql`update tasks set description_mentions = ${sql.json(told999)} where id = ${project.task}`
    const text = await one()
    expect(await send(member, [text.mention(guest, manager)])).toEqual(applied)
    expect(await known()).toEqual([...told999, guest.membershipId])
    expect(await send(member, [text.mention(manager), text.type('!')])).toEqual(applied)
    expect([await told(guest), await told(manager)]).toEqual([[member.membershipId], []])
    expect(await rowsOf()).toHaveLength(3)
  })
})

describe('directly, past the write API', () => {
  it('nobody adds rows or changes who is mentioned', async () => {
    const { data } = (await one()).type('Hello')
    for (const { id } of [member, manager, admin]) {
      const row = { ...data, id: randomUUID() } as Record<string, string>
      expect(await attempt(id, (tx) => tx`insert into task_updates ${tx(row)}`)).toBe(DENIED)
      const change = attempt(
        id,
        (tx) => tx`update tasks set description_mentions = '["x"]' where id = ${project.task}`,
      )
      expect(await change).toBe(DENIED)
    }
  })
})
