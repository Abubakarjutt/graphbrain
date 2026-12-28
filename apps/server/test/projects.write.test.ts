import { createHash, randomUUID } from 'node:crypto'
import { DEFAULT_STATUSES, LINK_NAMESPACE, type RejectionCode, type WriteOp } from '@graphbrain/domain'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addMember, testApp, type Person } from './helpers/app'
import { as } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'
import { addProject, insertRow, type TestProject } from './helpers/projects'

/*
 * The write API for projects, their people, statuses and labels: the management rows of
 * the table in section 4 of docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md,
 * copied by hand, and the rules in section 5.
 */

afterAll(() => sql.end())

const { call } = testApp()
const send = (by: { token: string }, ops: unknown[], clientTxId: string = randomUUID()) =>
  call('POST', '/sync/transactions', by.token, { clientTxId, ops }, { 'x-client-schema': '1' })

const op = (
  kind: WriteOp['op'],
  table: string,
  id: string,
  data?: Record<string, unknown>,
): WriteOp => ({ op: kind, table, id, data })
const patch = (table: string, id: string, data: Record<string, unknown>) =>
  op('PATCH', table, id, data)
const remove = (table: string, id: string) => op('DELETE', table, id)

const applied = { status: 200, body: { applied: true } }
const rejected = (code: RejectionCode) => ({ status: 200, body: { applied: false, code } })

// People are never changed by a test, unless it makes its own.
let orgId: string
let foreignOrgId: string
const people = {} as Record<Who, Person>
let newcomer: Person // active, without the permission, on no project
const WHO = [
  ...['admin', 'manager', 'unpermitted', 'member', 'guest', 'guestManager'],
  ...['permitted', 'colleague', 'hr', 'removed', 'deactivated', 'outsider'],
] as const
type Who =
  | 'admin' // of the company, on no project
  | 'manager'
  | 'unpermitted' // has the role on the project, not the permission
  | 'member'
  | 'guest'
  | 'guestManager' // has the role, which counts for nothing
  | 'permitted' // has the permission, on no project
  | 'colleague'
  | 'hr'
  | 'removed' // was a manager of the project
  | 'deactivated' // still is one
  | 'outsider' // admin of another company

const allow = (person: Person) =>
  sql`update memberships set can_manage_projects = true where id = ${person.membershipId}`
async function permittedPerson() {
  const person = await addMember(orgId, 'member')
  await allow(person)
  return person
}

beforeAll(async () => {
  for (const who of ['admin', 'outsider'] as const) {
    const user = await createUser(uniqueEmail(who))
    const org = await createOrg(user.id)
    people[who] = { ...user, membershipId: org.membershipId }
    if (who === 'admin') orgId = org.orgId
    else foreignOrgId = org.orgId
  }
  for (const who of ['manager', 'permitted', 'removed', 'deactivated'] as const) {
    people[who] = await permittedPerson()
  }
  for (const who of ['unpermitted', 'member', 'colleague'] as const) {
    people[who] = await addMember(orgId, 'member')
  }
  people.guest = await addMember(orgId, 'guest')
  people.guestManager = await addMember(orgId, 'guest')
  people.hr = await addMember(orgId, 'hr')
  newcomer = await addMember(orgId, 'member')
  await sql`update memberships set status = 'deactivated'
    where id = ${people.deactivated.membershipId}`
})

let project: TestProject
beforeEach(async () => {
  const { manager, unpermitted, member, guest, guestManager, removed, deactivated } = people
  project = await addProject(orgId, manager, [
    ...[manager, unpermitted, guestManager, removed, deactivated].map(
      (one): [Person, 'manager'] => [one, 'manager'],
    ),
    [member],
    [guest],
  ])
  await sql`delete from project_members
    where project_id = ${project.id} and membership_id = ${removed.membershipId}`
})

const newProject = (by: Person, id: string, data: Record<string, unknown> = {}) =>
  op('PUT', 'projects', id, {
    ...{ org_id: orgId, name: 'Mobile', key: 'MOB', colour: 'blue' },
    ...{ created_by_membership_id: by.membershipId, ...data },
  })
const newMember = (
  projectId: string,
  person: Person,
  role = 'member',
  id: string = randomUUID(),
  org = orgId,
) =>
  op('PUT', 'project_members', id, {
    ...{ org_id: org, project_id: projectId, membership_id: person.membershipId, role },
  })
const newStatus = (projectId: string, data: Record<string, unknown> = {}, id = randomUUID()) =>
  op('PUT', 'project_statuses', id as string, {
    ...{ org_id: orgId, project_id: projectId, name: 'Blocked', category: 'in_progress' },
    ...{ colour: 'red', position: 'W', ...data },
  })
const newLabel = (projectId: string, data: Record<string, unknown> = {}, id = randomUUID()) =>
  op('PUT', 'project_labels', id as string, {
    ...{ org_id: orgId, project_id: projectId, name: 'Idea', colour: 'green', ...data },
  })
const defaultStatuses = (projectId: string) =>
  DEFAULT_STATUSES.map((status, i) =>
    newStatus(projectId, { ...status, position: `V${i + 1}`, colour: 'grey' }),
  )
/** What a device queues when somebody makes a project. */
const creation = (by: Person, id: string, data: Record<string, unknown> = {}) => [
  newProject(by, id, data),
  newMember(id, by, 'manager'),
  ...defaultStatuses(id),
]

/** As linkId in apps/client/src/data/tasks.ts. */
function appId(projectId: string, { membershipId }: Person) {
  const hash = createHash('sha1').update(Buffer.from(LINK_NAMESPACE, 'hex'))
  const bytes = hash.update(`${projectId}:${membershipId}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

const row = async (table: string, id: string) =>
  (await sql`select * from ${sql(table)} where id = ${id}`)[0]
const linkOf = async (projectId: string, person: Person) =>
  (await sql`select id, role from project_members
    where project_id = ${projectId} and membership_id = ${person.membershipId}`)[0] as
    | { id: string; role: string }
    | undefined
const linkId = async (person: Person) => (await linkOf(project.id, person))!.id
const archive = () => sql`update projects set archived_at = now() where id = ${project.id}`

describe('who may do what', () => {
  // Projects a person is not on do not exist for them.
  const manages: Record<Who, RejectionCode | null> = {
    ...{ admin: null, manager: null },
    ...{ unpermitted: 'forbidden', member: 'forbidden', guest: 'forbidden' },
    ...{ guestManager: 'forbidden', permitted: 'not_found', colleague: 'not_found' },
    ...{ hr: 'not_found', removed: 'not_found', deactivated: 'not_found', outsider: 'not_found' },
  }
  const creates: Record<Who, RejectionCode | null> = {
    ...{ admin: null, manager: null, permitted: null, removed: null },
    ...{ unpermitted: 'forbidden', member: 'forbidden', guest: 'forbidden' },
    ...{ guestManager: 'forbidden', colleague: 'forbidden', hr: 'forbidden' },
    ...{ deactivated: 'forbidden', outsider: 'forbidden' },
  }
  const answer = (code: RejectionCode | null) => (code ? rejected(code) : applied)

  it.each(WHO)('create a project: %s', async (who) => {
    const id = randomUUID()
    expect(await send(people[who], creation(people[who], id))).toEqual(answer(creates[who]))
    expect(await row('projects', id)).toEqual(creates[who] ? undefined : expect.anything())
  })

  const actions: Record<string, () => Promise<WriteOp[]> | WriteOp[]> = {
    'change the settings': () => [
      patch('projects', project.id, { name: 'New', key: 'NEW', colour: 'red' }),
    ],
    'add a member': () => [newMember(project.id, newcomer)],
    'add a manager': () => [newMember(project.id, people.permitted, 'manager')],
    'make a manager a member': async () => [
      patch('project_members', await linkId(people.unpermitted), { role: 'member' }),
    ],
    'remove a member': async () => [remove('project_members', await linkId(people.guest))],
    'add a status': () => [newStatus(project.id)],
    'change a status': () => [patch('project_statuses', project.todo, { name: 'Later' })],
    'add a label': () => [newLabel(project.id)],
    'change a label': () => [patch('project_labels', project.label, { name: 'Later' })],
    'delete a label': () => [remove('project_labels', project.label)],
    'archive the project': () => [
      patch('projects', project.id, { archived_at: new Date().toISOString() }),
    ],
  }
  describe.each(Object.keys(actions))('%s', (action) => {
    it.each(WHO)('%s', async (who) => {
      expect(await send(people[who], await actions[action]!())).toEqual(answer(manages[who]))
    })
  })

  it.each(WHO)('delete a status: %s', async (who) => {
    const id = await insertRow('project_statuses', {
      ...{ org_id: orgId, project_id: project.id, name: 'Extra', category: 'in_progress' },
      ...{ colour: 'red', position: 'Z' },
    })
    const result = await send(people[who], [remove('project_statuses', id)])
    expect(result).toEqual(answer(manages[who]))
    expect(await row('project_statuses', id)).toEqual(manages[who] ? expect.anything() : undefined)
  })

  it.each(WHO)('restore an archived project: %s', async (who) => {
    await archive()
    const result = await send(people[who], [patch('projects', project.id, { archived_at: null })])
    expect(result).toEqual(answer(manages[who]))
    const { archived_at } = (await row('projects', project.id))!
    expect(archived_at).toEqual(manages[who] ? expect.any(Date) : null)
  })

  // Admins do that through a route of its own, while online.
  it.each(WHO)('delete a project: %s', async (who) => {
    expect(await send(people[who], [remove('projects', project.id)])).toEqual(rejected('forbidden'))
    expect(await row('projects', project.id)).toBeDefined()
  })
})

describe('creating a project', () => {
  it('takes its people, statuses and labels in one transaction', async () => {
    const { permitted, member, guest, admin } = people
    const id = randomUUID()
    const ops = [
      ...creation(permitted, id, { name: '  Mobile ' }),
      newMember(id, member),
      newMember(id, guest),
      newMember(id, admin, 'manager'),
      newLabel(id),
    ]
    expect(await send(permitted, ops)).toEqual(applied)
    expect(await row('projects', id)).toMatchObject({
      ...{ org_id: orgId, name: 'Mobile', colour: 'blue', archived_at: null },
      created_by_membership_id: permitted.membershipId,
    })
    expect(await linkOf(id, permitted)).toMatchObject({ role: 'manager' })
    expect(await linkOf(id, admin)).toMatchObject({ role: 'manager' })
    expect(await linkOf(id, guest)).toMatchObject({ role: 'member' })
    const statuses = await sql`select name, category from project_statuses
      where project_id = ${id} order by position`
    expect(statuses).toMatchObject([...DEFAULT_STATUSES])
    expect(await sql`select from project_labels where project_id = ${id}`).toHaveLength(1)
  })

  it('gives a key that is taken a digit instead of refusing the project', async () => {
    const [first, second] = [randomUUID(), randomUUID()]
    const { permitted } = people
    expect(await send(permitted, creation(permitted, first, { key: 'SAME' }))).toEqual(applied)
    expect(await send(permitted, creation(permitted, second, { key: 'SAME' }))).toEqual(applied)
    expect((await row('projects', second))!.key).toBe('SAME2')
  })

  it('needs a manager and both kinds of status', async () => {
    const { permitted, admin } = people
    const id = randomUUID()
    const [project, manager, ...statuses] = creation(permitted, id)
    expect(await send(permitted, [project, ...statuses])).toEqual(rejected('last_manager'))
    expect(await send(permitted, [project, manager])).toEqual(rejected('last_status'))
    expect(await send(permitted, [project, manager, statuses[0]])).toEqual(rejected('last_status'))
    expect(await send(permitted, [project, manager, statuses[3]])).toEqual(rejected('last_status'))
    const [bare, , ...theirs] = creation(admin, id)
    expect(await send(admin, [bare, ...theirs])).toEqual(rejected('last_manager'))
    expect(await row('projects', id)).toBeUndefined()
  })

  it('starts with whoever creates it as its manager', async () => {
    const { permitted, admin, member } = people
    for (const by of [permitted, admin]) {
      const id = randomUUID()
      const [project, manager, ...statuses] = creation(by, id)
      const first = [project, newMember(id, member), manager, ...statuses]
      expect(await send(by, first)).toEqual(rejected('invalid'))
      const asMember = [project, newMember(id, by), ...statuses]
      expect(await send(by, asMember)).toEqual(rejected('invalid'))
    }
  })

  it('cannot be done in the name of somebody else or in another company', async () => {
    const { admin, manager, outsider } = people
    const id = randomUUID()
    expect(await send(admin, creation(manager, id))).toEqual(rejected('forbidden'))
    const there = { org_id: foreignOrgId }
    expect(await send(admin, creation(admin, id, there))).toEqual(rejected('forbidden'))
    expect(await send(outsider, [newProject(outsider, project.id, there)])).toEqual(
      rejected('invalid'),
    )
    expect(await row('projects', project.id)).toMatchObject({ org_id: orgId, name: 'Website' })
  })

  it('refuses bad details and unknown fields', async () => {
    const { permitted } = people
    const id = randomUUID()
    for (const bad of [
      ...[{ name: ' ' }, { name: 'x'.repeat(121) }, { key: 'web' }, { key: 'TOOLONG' }],
      ...[{ key: null }, { colour: '' }, { colour: null }, { colour: 'red; x' }],
    ]) {
      const result = await send(permitted, creation(permitted, id, bad))
      expect(result, JSON.stringify(bad)).toEqual(rejected('invalid'))
    }
    expect(await send(permitted, creation(permitted, id, { next_number: 5 }))).toEqual(
      rejected('unknown_field'),
    )
  })

  it('applies once when sent twice', async () => {
    const { permitted } = people
    const clientTxId = randomUUID()
    const ops = creation(permitted, randomUUID())
    expect(await send(permitted, ops, clientTxId)).toEqual(applied)
    expect(await send(permitted, ops, clientTxId)).toEqual(applied)
  })
})

describe('the managers of a project', () => {
  it('are never none, and never only people who cannot manage', async () => {
    const { manager, admin } = people
    // The unpermitted, the guest and the deactivated person still have the role.
    const link = await linkId(manager)
    for (const by of [manager, admin]) {
      for (const change of [
        remove('project_members', link),
        patch('project_members', link, { role: 'member' }),
      ]) {
        expect(await send(by, [change])).toEqual(rejected('last_manager'))
      }
    }
    expect(await linkOf(project.id, manager)).toMatchObject({ role: 'manager' })
  })

  it('cannot all go at once, so that a project is never empty', async () => {
    const links = await sql`select id from project_members where project_id = ${project.id}`
    const all = links.map((link) => remove('project_members', link.id as string))
    expect(await send(people.admin, all)).toEqual(rejected('last_manager'))
    const left = await sql`select from project_members where project_id = ${project.id}`
    expect(left).toHaveLength(links.length)
  })

  it('may be replaced in one transaction, in any order', async () => {
    const { manager, permitted, admin } = people
    const link = await linkId(manager)
    const add = newMember(project.id, permitted, 'manager')
    // Refused at the end only, and the person who hands over is gone by then.
    expect(await send(manager, [add, remove('project_members', link)])).toEqual(applied)
    expect(await linkOf(project.id, manager)).toBeUndefined()
    const back = newMember(project.id, manager, 'manager')
    const swap = [remove('project_members', add.id), back]
    expect(await send(admin, swap)).toEqual(applied)
  })

  it('hold the permission or are admins, and are never guests', async () => {
    const { admin, manager, member, guest, guestManager, hr } = people
    for (const [by, person] of [
      ...[[manager, newcomer], [admin, newcomer], [admin, hr]],
    ] as [Person, Person][]) {
      expect(await send(by, [newMember(project.id, person, 'manager')])).toEqual(
        rejected('forbidden'),
      )
    }
    const promote = async (person: Person) =>
      patch('project_members', await linkId(person), { role: 'manager' })
    expect(await send(admin, [await promote(member)])).toEqual(rejected('forbidden'))
    expect(await send(admin, [await promote(guest)])).toEqual(rejected('forbidden'))

    const demote = patch('project_members', await linkId(guestManager), { role: 'member' })
    expect(await send(admin, [demote])).toEqual(applied)
    // Has the permission all the same.
    expect(await send(admin, [await promote(guestManager)])).toEqual(rejected('forbidden'))
  })

  it('can be a member who holds the permission', async () => {
    const { manager, permitted, admin } = people
    const adding = [newMember(project.id, permitted), newMember(project.id, admin)]
    expect(await send(manager, adding)).toEqual(applied)
    const promotions = adding.map(({ id }) => patch('project_members', id, { role: 'manager' }))
    expect(await send(manager, promotions)).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toMatchObject({ role: 'manager' })
  })
})

describe('the people of a project', () => {
  it('are active people of the company', async () => {
    const { admin, outsider } = people
    const left = await addMember(orgId, 'member', 'deactivated')
    expect(await send(admin, [newMember(project.id, left)])).toEqual(rejected('deactivated'))
    expect(await send(admin, [newMember(project.id, outsider)])).toEqual(rejected('not_found'))
    const nobody = { ...left, membershipId: randomUUID() }
    expect(await send(admin, [newMember(project.id, nobody)])).toEqual(rejected('not_found'))
  })

  it('cannot get the role back after they left the company', async () => {
    const { admin, deactivated } = people
    const link = await linkId(deactivated)
    const change = (role: string) => [patch('project_members', link, { role })]
    expect(await send(admin, change('member'))).toEqual(applied)
    expect(await send(admin, change('manager'))).toEqual(rejected('deactivated'))
  })

  it('are added once, also by two people offline', async () => {
    const { admin, manager, permitted } = people
    expect(await send(manager, [newMember(project.id, permitted)])).toEqual(applied)
    expect(await send(admin, [newMember(project.id, permitted)])).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toMatchObject({ role: 'member' })
    // Adding never takes the role away, but can give it.
    expect(await send(admin, [newMember(project.id, permitted, 'manager')])).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toMatchObject({ role: 'manager' })
    expect(await send(admin, [newMember(project.id, permitted)])).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toMatchObject({ role: 'manager' })
  })

  it('are found by the id that the app makes, when somebody else added them first', async () => {
    const { admin, manager, permitted } = people
    const theirs = newMember(project.id, permitted)
    const id = appId(project.id, permitted)
    expect(await send(admin, [theirs])).toEqual(applied)
    expect(await send(manager, [newMember(project.id, permitted, 'member', id)])).toEqual(applied)
    const role = (to: string) => send(manager, [patch('project_members', id, { role: to })])
    expect(await role('manager')).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toEqual({ id: theirs.id, role: 'manager' })
    expect(await role('member')).toEqual(applied)
    // Only for who manages the project.
    for (const by of [people.guest, people.member, people.outsider]) {
      const { body } = await send(by, [remove('project_members', id)])
      expect(body).toMatchObject({ applied: false })
    }
    expect(await linkOf(project.id, permitted)).toEqual({ id: theirs.id, role: 'member' })
    expect(await send(manager, [remove('project_members', id)])).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toBeUndefined()
    // Again, now that they are gone.
    expect(await send(admin, [remove('project_members', id)])).toEqual(applied)
    expect(await send(people.guest, [remove('project_members', id)])).toEqual(rejected('not_found'))
  })

  it('keep the role when two devices add them with the same id', async () => {
    const { admin, manager, permitted, member } = people
    const add = (role: string) => newMember(project.id, permitted, role, appId(project.id, permitted))
    expect(await send(admin, [add('manager')])).toEqual(applied)
    expect(await send(manager, [add('member')])).toEqual(applied)
    expect(await linkOf(project.id, permitted)).toMatchObject({ role: 'manager' })
    const other = newMember(project.id, member, 'member', appId(project.id, permitted))
    expect(await send(manager, [other])).toEqual(rejected('invalid'))
  })

  it('cannot take the id of somebody else on another project', async () => {
    const { admin, manager, permitted, member } = people
    const mine = await addProject(orgId, permitted, [[permitted, 'manager']])
    const id = appId(project.id, newcomer)
    const taking = newMember(mine.id, member, 'member', id)
    expect(await send(permitted, [taking])).toEqual(rejected('invalid'))
    // Nor past the write API: people may insert rows directly.
    const directly = (one: string) =>
      as(permitted.id, (tx) => tx`insert into project_members ${tx({ ...taking.data, id: one } as never)}`)
    await expect(directly(id)).rejects.toMatchObject({ constraint_name: 'project_members_id_check' })
    await directly(appId(mine.id, member))

    expect(await send(manager, [newMember(project.id, newcomer, 'member', id)])).toEqual(applied)
    expect(await send(admin, [remove('project_members', id)])).toEqual(applied)
    expect(await linkOf(project.id, newcomer)).toBeUndefined()
    expect(await linkOf(mine.id, member)).toMatchObject({ role: 'member' })
  })

  it('are removed once, also by two people offline', async () => {
    const { admin, manager, member, guest, permitted } = people
    const gone = [remove('project_members', await linkId(member))]
    expect(await send(manager, gone)).toEqual(applied)
    expect(await send(admin, gone)).toEqual(applied)
    for (const by of [guest, permitted, people.outsider]) {
      expect(await send(by, gone)).toEqual(rejected('not_found'))
    }
    expect(await send(admin, [remove('project_members', randomUUID())])).toEqual(
      rejected('not_found'),
    )
  })

  it('stay with their project', async () => {
    const other = await addProject(orgId, people.manager, [[people.manager, 'manager']])
    const link = await linkId(people.member)
    for (const data of [
      { project_id: other.id },
      { membership_id: newcomer.membershipId },
      { org_id: foreignOrgId },
    ]) {
      expect(await send(people.admin, [patch('project_members', link, data)])).toEqual(
        rejected('invalid'),
      )
    }
    const bad = [patch('project_members', link, { role: 'owner' })]
    expect(await send(people.admin, bad)).toEqual(rejected('invalid'))
  })
})

describe('statuses and labels', () => {
  it('keep one status for work not started and one for finished work', async () => {
    const { manager } = people
    await sql`delete from tasks where project_id = ${project.id}`
    for (const id of [project.todo, project.done]) {
      expect(await send(manager, [remove('project_statuses', id)])).toEqual(rejected('last_status'))
      const change = patch('project_statuses', id, { category: 'in_progress' })
      expect(await send(manager, [change])).toEqual(rejected('last_status'))
    }
    // Only the end counts.
    const replace = [
      remove('project_statuses', project.todo),
      newStatus(project.id, { category: 'not_started' }),
    ]
    expect(await send(manager, replace)).toEqual(applied)
    const swap = [
      patch('project_statuses', project.done, { category: 'not_started' }),
      patch('project_statuses', replace[1]!.id, { category: 'finished' }),
    ]
    expect(await send(manager, swap)).toEqual(applied)
  })

  it('refuses to delete a status in use, also by a task in the bin', async () => {
    const { manager } = people
    const id = randomUUID()
    expect(await send(manager, [newStatus(project.id, {}, id)])).toEqual(applied)
    await sql`update tasks set status_id = ${id} where id = ${project.subtask}`
    const gone = [remove('project_statuses', id)]
    expect(await send(manager, gone)).toEqual(rejected('invalid'))
    await sql`update tasks set deleted_at = now() where id = ${project.subtask}`
    expect(await send(manager, gone)).toEqual(rejected('invalid'))
    await sql`update tasks set status_id = ${project.todo} where id = ${project.subtask}`
    expect(await send(manager, gone)).toEqual(applied)
  })

  it('need a colour, a name and a position that can be ordered', async () => {
    const { manager } = people
    for (const bad of [
      ...[{ position: '' }, { position: 'V0' }, { position: 'a-b' }, { position: 'V\n' }],
      ...[{ position: 'V'.repeat(513) }, { position: 5 }, { position: null }],
      ...[{ colour: undefined }, { colour: 'not a colour' }, { name: '' }, { category: 'later' }],
    ]) {
      const label = JSON.stringify(bad)
      expect(await send(manager, [newStatus(project.id, bad)]), label).toEqual(rejected('invalid'))
      // Without a value it changes nothing.
      if (Object.values(bad)[0] === undefined) continue
      const change = patch('project_statuses', project.todo, bad)
      expect(await send(manager, [change]), label).toEqual(rejected('invalid'))
    }
    for (const bad of [{ colour: undefined }, { name: ' ' }]) {
      expect(await send(manager, [newLabel(project.id, bad)])).toEqual(rejected('invalid'))
    }
    const unknown = [newLabel(project.id, { position: 'V' })]
    expect(await send(manager, unknown)).toEqual(rejected('unknown_field'))
  })

  it('stay with their project, and are found only through it', async () => {
    const { manager, admin } = people
    const other = await addProject(orgId, manager, [[manager, 'manager']])
    for (const [table, id] of [
      ['project_statuses', project.todo],
      ['project_labels', project.label],
    ] as const) {
      for (const data of [{ project_id: other.id }, { org_id: foreignOrgId }]) {
        expect(await send(manager, [patch(table, id, data)])).toEqual(rejected('invalid'))
      }
      expect(await send(manager, [remove(table, randomUUID())])).toEqual(rejected('not_found'))
    }
    // Made for a project, with the company of another.
    const mixed = { org_id: foreignOrgId }
    expect(await send(admin, [newStatus(project.id, mixed)])).toEqual(rejected('not_found'))
    expect(await send(admin, [newLabel(project.id, mixed)])).toEqual(rejected('not_found'))
    const member = newMember(project.id, newcomer, 'member', randomUUID(), foreignOrgId)
    expect(await send(admin, [member])).toEqual(rejected('not_found'))
    expect(await send(admin, [newStatus(randomUUID())])).toEqual(rejected('not_found'))
  })

  it('takes a full row for one that exists as a change', async () => {
    const { manager } = people
    const ops = [
      newStatus(project.id, { category: 'not_started', name: 'Ideas' }, project.todo as never),
      newLabel(project.id, { name: 'Defect' }, project.label as never),
    ]
    expect(await send(manager, ops)).toEqual(applied)
    expect(await row('project_statuses', project.todo)).toMatchObject({ name: 'Ideas' })
    expect(await row('project_labels', project.label)).toMatchObject({ name: 'Defect' })
  })
})

describe('an archived project', () => {
  beforeEach(archive)

  it.each(['admin', 'manager'] as const)('changes only by being restored: %s', async (who) => {
    const by = people[who]
    const link = await linkId(people.member)
    for (const change of [
      patch('projects', project.id, { name: 'New' }),
      patch('projects', project.id, { key: 'NEW' }),
      patch('projects', project.id, { colour: 'red' }),
      patch('projects', project.id, { name: 'New', archived_at: null }),
      newMember(project.id, newcomer),
      patch('project_members', link, { role: 'member' }),
      remove('project_members', link),
      newStatus(project.id),
      patch('project_statuses', project.todo, { name: 'New' }),
      remove('project_statuses', project.done),
      newLabel(project.id),
      patch('project_labels', project.label, { name: 'New' }),
      remove('project_labels', project.label),
    ]) {
      expect(await send(by, [change]), JSON.stringify(change)).toEqual(rejected('project_archived'))
    }
    const restore = patch('projects', project.id, { archived_at: null })
    const rename = patch('projects', project.id, { name: 'New' })
    expect(await send(by, [restore, rename])).toEqual(applied)
    expect(await row('projects', project.id)).toMatchObject({ name: 'New', archived_at: null })
  })

  it('keeps the first date when two people archive it', async () => {
    const before = (await row('projects', project.id))!.archived_at
    const again = patch('projects', project.id, { archived_at: '2030-01-01T00:00:00Z' })
    expect(await send(people.manager, [again])).toEqual(applied)
    expect((await row('projects', project.id))!.archived_at).toEqual(before)
  })
})

describe('changing a project', () => {
  it('leaves its company and creator alone', async () => {
    for (const [data, code] of [
      [{ org_id: foreignOrgId }, 'invalid'],
      [{ created_by_membership_id: people.member.membershipId }, 'invalid'],
      [{ next_number: 1 }, 'unknown_field'],
      [{ key: 'x' }, 'invalid'],
    ] as const) {
      expect(await send(people.manager, [patch('projects', project.id, data)])).toEqual(
        rejected(code),
      )
    }
  })

  it('records a refusal for the company, also one found at the end', async () => {
    const by = await permittedPerson()
    const own = await addProject(orgId, by, [[by, 'manager']])
    const link = (await linkOf(own.id, by))!.id
    const ops = [remove('project_members', link), patch('profiles', by.id, { full_name: 'Ann' })]
    expect(await send(by, ops)).toEqual(rejected('last_manager'))
    for (const [table, id] of [
      ['projects', own.id],
      ['project_statuses', own.todo],
      ['project_labels', own.label],
    ] as const) {
      expect(await send(by, [patch(table, id, { name: '' })])).toEqual(rejected('invalid'))
    }
    const recorded = await sql`select org_id from write_rejections where user_id = ${by.id}`
    expect(recorded.map((one) => one.org_id)).toEqual(Array(4).fill(orgId))
  })
})

describe('email notifications', () => {
  it('are switched off and on by the person, as a device or JSON writes it', async () => {
    const { member, admin } = people
    const set = (value: unknown) => patch('profiles', member.id, { email_notifications: value })
    for (const [value, stored] of [[0, false], [1, true], [false, false], [true, true]]) {
      expect(await send(member, [set(value)])).toEqual(applied)
      expect((await row('profiles', member.id))!.email_notifications).toBe(stored)
    }
    for (const bad of [2, 'no', null]) {
      expect(await send(member, [set(bad)])).toEqual(rejected('invalid'))
    }
    expect(await send(admin, [set(0)])).toEqual(rejected('not_found'))
  })
})

describe('somebody active in two companies', () => {
  it('has in each only the rights they have there', async () => {
    const both = await permittedPerson()
    const membershipId = randomUUID()
    await sql`insert into memberships (id, org_id, user_id, role)
      values (${membershipId}, ${foreignOrgId}, ${both.id}, 'member')`
    const { manager, outsider } = people
    const there = { ...both, membershipId }
    const link: [Person, 'manager'] = [manager, 'manager']
    const here = await addProject(orgId, manager, [link, [both, 'manager']])
    const abroad = await addProject(foreignOrgId, outsider, [[outsider, 'manager'], [there]])
    const rename = (id: string) => patch('projects', id, { name: 'New' })

    expect(await send(both, [rename(here.id)])).toEqual(applied)
    expect(await send(both, [rename(here.id), rename(abroad.id)])).toEqual(rejected('forbidden'))
    const elsewhere = { org_id: foreignOrgId }
    expect(await send(both, creation(both, randomUUID()))).toEqual(applied)
    expect(await send(both, creation(there, randomUUID(), elsewhere))).toEqual(rejected('forbidden'))
    // Their membership in one company counts for nothing in the other.
    expect(await send(both, creation(there, randomUUID()))).toEqual(rejected('forbidden'))

    // Each refusal belongs to the company of the operation that caused it.
    const recorded = await sql`select org_id from write_rejections
      where user_id = ${both.id} order by created_at`
    expect(recorded.map((one) => one.org_id)).toEqual([foreignOrgId, foreignOrgId, orgId])
  })
})

describe('looking something up as the owner', () => {
  it('ends before the next operation, which sees only what the user may see', async () => {
    const { manager, guest, colleague } = people
    const hidden = await addProject(orgId, colleague, [[colleague]])
    const link = await linkId(guest)
    const gone = remove('project_members', link)
    expect(await send(manager, [gone])).toEqual(applied)
    // An id that is taken in a project they cannot see. As the owner the label would be found,
    // and the answer would be `not_found`.
    const taken = newLabel(project.id, {}, hidden.label as never)
    expect(await send(manager, [taken])).toEqual(rejected('invalid'))
    // The second removal looks in the audit log, as the owner.
    expect(await send(manager, [gone, taken])).toEqual(rejected('invalid'))
  })
})
