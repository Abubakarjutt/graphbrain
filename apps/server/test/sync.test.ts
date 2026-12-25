import { randomUUID } from 'node:crypto'
import { MAX_TRANSACTION_OPS, type RejectionCode, type WriteOp } from '@graphbrain/domain'
import postgres from 'postgres'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTokenVerifier } from '../src/auth'
import { addDepartment, addMember, overlap, testApp, type Person } from './helpers/app'
import { createOrg, createUser, databaseUrl, sql, supabaseUrl, uniqueEmail } from './helpers/db'

afterAll(() => sql.end())

const { call } = testApp()
const schemaHeader = { 'x-client-schema': '1' }
let orgId: string
let admin: Person
let foreign: { orgId: string; admin: Person; departmentId: string; linkId: string }

async function company() {
  const user = await createUser(uniqueEmail('admin'))
  const org = await createOrg(user.id)
  return { orgId: org.orgId, admin: { ...user, membershipId: org.membershipId } }
}

beforeEach(async () => {
  ;({ orgId, admin } = await company())
  const other = await company()
  const departmentId = await addDepartment(other.orgId)
  const linkId = await link(departmentId, other.admin.membershipId, other.orgId)
  foreign = { ...other, departmentId, linkId }
})

async function link(departmentId: string, membershipId: string, org = orgId) {
  const id = randomUUID()
  await sql`insert into department_members (id, org_id, department_id, membership_id)
    values (${id}, ${org}, ${departmentId}, ${membershipId})`
  return id
}

const send = (by: { token: string }, ops: unknown[], clientTxId: string = randomUUID()) =>
  call('POST', '/sync/transactions', by.token, { clientTxId, ops }, schemaHeader)

const op = (
  kind: WriteOp['op'],
  table: string,
  id: string,
  data?: Record<string, unknown>,
): WriteOp => ({ op: kind, table, id, data })
const newDepartment = (id: string, data: Record<string, unknown> = {}) =>
  op('PUT', 'departments', id, { org_id: orgId, name: 'Ops', ...data })
const addTo = (departmentId: string, membershipId: string, id: string = randomUUID()) =>
  op('PUT', 'department_members', id, {
    org_id: orgId,
    department_id: departmentId,
    membership_id: membershipId,
  })

const applied = { status: 200, body: { applied: true } }
const rejected = (code: RejectionCode) => ({ status: 200, body: { applied: false, code } })

const department = async (id: string) => (await sql`select * from departments where id = ${id}`)[0]
const rejections = (userId: string) =>
  sql`select * from write_rejections where user_id = ${userId} order by created_at`
const appliedIds = async (userId: string) =>
  (await sql`select client_tx_id from applied_transactions where user_id = ${userId}`).map(
    (row) => row.client_tx_id as string,
  )

describe('a transaction', () => {
  it('applies all its operations, recorded as the user’s action', async () => {
    const [parent, child] = [randomUUID(), randomUUID()]
    const res = await send(admin, [
      newDepartment(parent, { name: '  Ops ' }),
      newDepartment(child, { parent_id: parent, lead_membership_id: admin.membershipId }),
      addTo(child, admin.membershipId),
      op('PATCH', 'memberships', admin.membershipId, { title: 'Founder' }),
      op('PATCH', 'orgs', orgId, { name: 'Acme', currency: 'PKR', timezone: 'Asia/Karachi' }),
    ])
    expect(res).toEqual(applied)
    expect(await department(parent)).toMatchObject({ name: 'Ops', parent_id: null })
    expect(await department(child)).toMatchObject({ parent_id: parent })
    expect(await sql`select name, currency from orgs where id = ${orgId}`).toMatchObject([
      { name: 'Acme', currency: 'PKR' },
    ])
    const events = await sql`select distinct actor_id from audit_events
      where org_id = ${orgId} and entity in ('departments', 'department_members')`
    expect(events).toMatchObject([{ actor_id: admin.id }])
    expect(await rejections(admin.id)).toHaveLength(0)
  })

  it('applies nothing when one operation fails, and stores what was sent', async () => {
    const id = randomUUID()
    const clientTxId = randomUUID()
    const ops = [newDepartment(id), newDepartment(randomUUID(), { name: '   ' })]
    expect(await send(admin, ops, clientTxId)).toEqual(rejected('invalid'))
    expect(await department(id)).toBeUndefined()
    const rows = await rejections(admin.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      org_id: orgId,
      client_tx_id: clientTxId,
      reason_code: 'invalid',
      message: expect.stringMatching(/\w/),
      payload: JSON.parse(JSON.stringify({ clientTxId, ops })),
      dismissed_at: null,
    })
  })

  it('applies once when sent twice', async () => {
    const id = randomUUID()
    const clientTxId = randomUUID()
    expect(await send(admin, [newDepartment(id)], clientTxId)).toEqual(applied)
    await sql`update departments set name = 'Later' where id = ${id}`
    expect(await send(admin, [newDepartment(id)], clientTxId)).toEqual(applied)
    expect((await department(id))!.name).toBe('Later')
  })

  it('applies once when sent twice at the same time', async () => {
    const membershipId = (await addMember(orgId, 'member')).membershipId
    const ops = [addTo(await addDepartment(orgId), membershipId)]
    const clientTxId = randomUUID()
    const results = await overlap(orgId, 1, () =>
      Promise.all([send(admin, ops, clientTxId), send(admin, ops, clientTxId)]),
    )
    expect(results).toEqual([applied, applied])
    expect(await appliedIds(admin.id)).toEqual([clientTxId])
    const events = await sql`select from audit_events
      where org_id = ${orgId} and entity = 'department_members'`
    expect(events).toHaveLength(1)
  })

  it('stays rejected when sent again, with one record', async () => {
    const id = randomUUID()
    const clientTxId = randomUUID()
    const ops = [newDepartment(id, { parent_id: randomUUID() })]
    expect(await send(admin, ops, clientTxId)).toEqual(rejected('not_found'))
    expect(await send(admin, ops, clientTxId)).toEqual(rejected('not_found'))
    expect(await rejections(admin.id)).toHaveLength(1)
  })

  it('is applied although another user used the same id', async () => {
    const clientTxId = randomUUID()
    expect(await send(foreign.admin, [op('PATCH', 'orgs', orgId, {})], clientTxId)).toEqual(
      rejected('not_found'),
    )
    const id = randomUUID()
    expect(await send(admin, [newDepartment(id)], clientTxId)).toEqual(applied)
    expect(await department(id)).toBeDefined()
  })

  it('is tried again after a deadlock, a limited number of times', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' })
    const id = randomUUID()
    const flaky = (failures: number) => {
      const begin = vi.fn((fn: never) =>
        begin.mock.calls.length <= failures ? Promise.reject(deadlock) : sql.begin(fn),
      )
      const app = testApp({ sql: { begin } as never })
      const body = { clientTxId: randomUUID(), ops: [newDepartment(id)] }
      const run = () => app.call('POST', '/sync/transactions', admin.token, body, schemaHeader)
      return { begin, run }
    }
    const always = flaky(Infinity)
    expect(await always.run()).toMatchObject({ status: 503 })
    expect(always.begin.mock.calls.length).toBeLessThan(10)
    expect(await department(id)).toBeUndefined()
    expect(await flaky(1).run()).toEqual(applied)
    expect(await department(id)).toBeDefined()
  })
})

describe('the request', () => {
  const body = () => ({ clientTxId: randomUUID(), ops: [newDepartment(randomUUID())] })

  it('needs a token that has not expired', async () => {
    const later = testApp({
      verifyToken: createTokenVerifier(supabaseUrl, () => new Date(Date.now() + 2 * 3600_000)),
    })
    for (const [app, token] of [
      [testApp(), null],
      [later, admin.token],
    ] as const) {
      const res = await app.call('POST', '/sync/transactions', token, body(), schemaHeader)
      expect(res).toMatchObject({ status: 401, body: { code: 'unauthorized' } })
    }
  })

  it.each([undefined, '0', '-1', '', 'x', '0.9'])('is refused from client schema %s', async (v) => {
    const headers: Record<string, string> = v === undefined ? {} : { 'x-client-schema': v }
    const sent = body()
    const res = await call('POST', '/sync/transactions', admin.token, sent, headers)
    expect(res).toMatchObject({ status: 426, body: { code: 'update_required' } })
    expect(await department(sent.ops[0]!.id)).toBeUndefined()
    expect(await appliedIds(admin.id)).toEqual([])
  })

  it('is refused without a transaction id or operations', async () => {
    for (const bad of [{ ops: [] }, { clientTxId: 'x', ops: [] }, { clientTxId: randomUUID() }]) {
      const res = await call('POST', '/sync/transactions', admin.token, bad, schemaHeader)
      expect(res).toMatchObject({ status: 400, body: { code: 'invalid' } })
    }
  })

  it('gets 503 while the database is down, and nothing is recorded', async () => {
    const dead = postgres('postgresql://postgres:postgres@127.0.0.1:1/postgres')
    const sent = body()
    const res = await testApp({ sql: dead }).call(
      'POST',
      '/sync/transactions',
      admin.token,
      sent,
      schemaHeader,
    )
    expect(res).toMatchObject({ status: 503, body: { code: 'unavailable' } })
    expect(await rejections(admin.id)).toHaveLength(0)
    expect(await appliedIds(admin.id)).toEqual([])
  })

  it('gets 5xx when the connection drops halfway, and nothing is recorded', async () => {
    const own = postgres(databaseUrl, { max: 1, onnotice: () => {} })
    const [backend] = await own`select pg_backend_pid() as pid`
    const holder = await sql.reserve()
    const sent = body()
    try {
      await holder`begin`
      await holder`select lock_org(${orgId})`
      const pending = testApp({ sql: own }).call(
        'POST',
        '/sync/transactions',
        admin.token,
        sent,
        schemaHeader,
      )
      await vi.waitFor(async () => {
        const waiting = await sql`select from pg_stat_activity
          where pid = ${backend!.pid} and wait_event = 'advisory'`
        expect(waiting).toHaveLength(1)
      })
      await sql`select pg_terminate_backend(${backend!.pid})`
      expect((await pending).status).toBeGreaterThanOrEqual(500)
    } finally {
      await holder`rollback`
      holder.release()
      await own.end()
    }
    expect(await rejections(admin.id)).toHaveLength(0)
    expect(await appliedIds(admin.id)).toEqual([])
    // The same transaction goes through later.
    expect(await send(admin, sent.ops, sent.clientTxId)).toEqual(applied)
  })
})

describe('one user cannot hold everybody up', () => {
  const zones = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      op('PATCH', 'profiles', admin.id, { timezone: i % 2 ? 'Asia/Karachi' : 'Europe/Berlin' }),
    )

  it('with too many operations, which are refused without waiting for a company', async () => {
    const holder = await sql.reserve()
    try {
      await holder`begin`
      await holder`select lock_org(${orgId})`
      expect(await send(admin, zones(MAX_TRANSACTION_OPS + 1))).toEqual(rejected('invalid'))
    } finally {
      await holder`rollback`
      holder.release()
    }
    const rows = await rejections(admin.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.payload.ops).toHaveLength(MAX_TRANSACTION_OPS + 1)
    expect(await sql`select timezone from profiles where id = ${admin.id}`).toMatchObject([
      { timezone: 'UTC' },
    ])
  })

  it('with as many time zone changes as fit', async () => {
    const start = performance.now()
    expect(await send(admin, zones(MAX_TRANSACTION_OPS))).toEqual(applied)
    // Looking each one up in pg_timezone_names took over 7 seconds.
    expect(performance.now() - start).toBeLessThan(4000)
  })

  it('with many transactions at once', async () => {
    const colleague = await addMember(orgId, 'hr')
    const add = () => [newDepartment(randomUUID())]
    const ids = Array.from({ length: 5 }, () => randomUUID())
    const [mine, theirs] = await overlap(orgId, 3, () =>
      Promise.all([
        Promise.all(ids.map((id) => send(admin, add(), id))),
        send(colleague, add()),
      ]),
    )
    expect(theirs).toEqual(applied)
    const busy = mine.filter((res) => res.status === 429)
    expect(busy).toHaveLength(3)
    expect(busy[0]!.body).toMatchObject({ code: 'busy' })
    expect(mine.filter((res) => res.status === 200)).toEqual([applied, applied])
    // Nothing was recorded for those, so they go through later.
    expect(await appliedIds(admin.id)).toHaveLength(2)
    for (const id of ids) expect(await send(admin, add(), id)).toEqual(applied)
    expect(await appliedIds(admin.id)).toHaveLength(5)
  })

  it('and gets their turn back after a failure', async () => {
    const { call: flaky } = testApp({ sql: { begin: () => Promise.reject(new Error('x')) } as never })
    for (let i = 0; i < 5; i += 1) {
      const body = { clientTxId: randomUUID(), ops: [] }
      const res = await flaky('POST', '/sync/transactions', admin.token, body, schemaHeader)
      expect(res.status).toBe(500)
    }
  })
})

describe('fields and tables', () => {
  it.each([
    ['memberships', { role: 'admin' }],
    ['memberships', { title: 'Boss', status: 'deactivated' }],
    ['memberships', { user_id: randomUUID() }],
    ['memberships', { deactivated_at: null }],
    ['orgs', { slug: 'mine' }],
    ['departments', { nonsense: 1 }],
    ['departments', { constructor: 1 }],
    ['departments', JSON.parse('{"__proto__":1}')],
    ['departments', JSON.parse('{"name":"A","__proto__":{"role":"admin"}}')],
  ])('of %s: %o has an unknown one', async (table, data) => {
    const id = { memberships: admin.membershipId, orgs: orgId }[table] ?? (await addDepartment(orgId))
    expect(await send(admin, [op('PATCH', table, id, data)])).toEqual(rejected('unknown_field'))
  })

  it('refuses a new email in a profile', async () => {
    const res = await send(admin, [op('PATCH', 'profiles', admin.id, { email: 'x@example.com' })])
    expect(res).toEqual(rejected('unknown_field'))
  })

  it.each(['invitations', 'audit_events', 'applied_transactions', 'nonsense', 'constructor', '__proto__'])(
    'refuses the table %s',
    async (table) => {
      expect(await send(admin, [op('PATCH', table, randomUUID(), {})])).toEqual(
        rejected('unknown_field'),
      )
    },
  )

  it('ignores the timestamps the server sets', async () => {
    const id = randomUUID()
    const stamps = { created_at: '2001-01-01T00:00:00Z', updated_at: 'whatever' }
    expect(await send(admin, [newDepartment(id, stamps)])).toEqual(applied)
    expect(await send(admin, [op('PATCH', 'departments', id, stamps)])).toEqual(applied)
    expect((await department(id))!.created_at.getFullYear()).toBeGreaterThan(2020)
  })
})

describe('bad input is a rejection, never a server error', () => {
  const cases: [string, () => unknown][] = [
    ['an operation that is no object', () => null],
    ['an unknown kind', () => ({ op: 'DROP', table: 'departments', id: randomUUID() })],
    ['an id that is no uuid', () => op('PATCH', 'departments', 'x', { name: 'A' })],
    ['data that is no object', () => ({ ...newDepartment(randomUUID()), data: 'x' })],
    ['no data', () => op('PUT', 'departments', randomUUID())],
    ['a name that is too long', () => newDepartment(randomUUID(), { name: 'a'.repeat(121) })],
    ['a name with NUL', () => newDepartment(randomUUID(), { name: 'a\u0000b' })],
    ['a field with half a character', () => newDepartment(randomUUID(), { 'a\ud800': '\udc00' })],
    ['a nested value', () => newDepartment(randomUUID(), { name: { a: ['\u0000'] } })],
    ['a field name with NUL', () => newDepartment(randomUUID(), { 'a\u0000': 1 })],
    ['a parent that is no uuid', () => newDepartment(randomUUID(), { parent_id: 'x' })],
    ['a date that is none', () => newDepartment(randomUUID(), { archived_at: 'soon' })],
    ...[
      '0000-01-01T00:00:00Z',
      '0001-01-01T00:00:00Z',
      '1999-12-31T23:59:59Z',
      '2000-01-01T00:00:00+05:00', // still 1999 in UTC
      '2101-01-01T00:00:00Z',
      '2100-12-31T23:00:00-05:00', // already 2101 in UTC
      '10000-01-01T00:00:00Z',
      '+010000-01-01T00:00:00Z',
      '2026-02-30T00:00:00Z',
      '2026-02-29 00:00:00Z',
      '2026-13-01T00:00:00Z',
      '2026-12-25T25:00:00Z',
      '2026-12-25T10:00:00Z (BC) Z',
      '2026-12-25T10:00:00',
      'infinity',
    ].map((date): [string, () => unknown] => [
      `the date ${date}`,
      () => newDepartment(randomUUID(), { archived_at: date }),
    ]),
    [
      'a title that is too long',
      () => op('PATCH', 'memberships', admin.membershipId, { title: 'a'.repeat(121) }),
    ],
    ['a title with NUL', () => op('PATCH', 'memberships', admin.membershipId, { title: '\u0000' })],
    ['an unknown time zone', () => op('PATCH', 'orgs', orgId, { timezone: 'Mars/Base' })],
    ['a currency that is none', () => op('PATCH', 'orgs', orgId, { currency: 'rupees' })],
    ['an empty company name', () => op('PATCH', 'orgs', orgId, { name: null })],
    ['a link as avatar', () => op('PATCH', 'profiles', admin.id, { avatar_path: 'https://x.y/z' })],
  ]
  it.each(cases)('%s', async (_name, make) => {
    const res = await send(admin, [make()])
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ applied: false, code: expect.stringMatching(/^(invalid|unknown_field)$/) })
    expect(await rejections(admin.id)).toHaveLength(1)
  })

  it('even when nested thousands deep', async () => {
    const { app } = testApp()
    const deep = '['.repeat(100_000) + ']'.repeat(100_000)
    const res = await app.request('/sync/transactions', {
      method: 'POST',
      headers: { authorization: `Bearer ${admin.token}`, ...schemaHeader },
      body: `{"clientTxId":"${randomUUID()}","ops":[{"op":"PATCH","table":"orgs","id":"${orgId}","data":{"name":${deep}}}]}`,
    })
    expect(await res.json()).toEqual({ applied: false, code: 'invalid' })
    expect(await rejections(admin.id)).toHaveLength(1)
  })
})

describe('another company', () => {
  it('cannot be changed through its row ids', async () => {
    const before = await snapshot()
    const ops = [
      op('PATCH', 'orgs', foreign.orgId, { name: 'Mine' }),
      op('PATCH', 'profiles', foreign.admin.id, { full_name: 'Mine' }),
      op('PATCH', 'memberships', foreign.admin.membershipId, { title: 'Mine' }),
      op('PATCH', 'departments', foreign.departmentId, { name: 'Mine' }),
      op('PATCH', 'department_members', foreign.linkId, { membership_id: admin.membershipId }),
      op('DELETE', 'department_members', foreign.linkId),
      newDepartment(randomUUID(), { parent_id: foreign.departmentId }),
      newDepartment(randomUUID(), { lead_membership_id: foreign.admin.membershipId }),
      addTo(foreign.departmentId, admin.membershipId),
      addTo(await addDepartment(orgId), foreign.admin.membershipId),
    ]
    for (const each of ops) {
      expect(await send(admin, [each]), JSON.stringify(each)).toEqual(rejected('not_found'))
      // The same answer as for an id that does not exist.
      if (each.op !== 'PUT') {
        expect(await send(admin, [{ ...each, id: randomUUID() }])).toEqual(rejected('not_found'))
      }
    }
    expect(await snapshot()).toEqual(before)
  })

  const snapshot = async () => [
    await sql`select * from orgs where id = ${foreign.orgId}`,
    await sql`select * from memberships where org_id = ${foreign.orgId}`,
    await sql`select * from departments where org_id = ${foreign.orgId}`,
    await sql`select * from department_members where org_id = ${foreign.orgId}`,
  ]

  it('cannot be written to by naming it, and is not told apart from one that does not exist', async () => {
    for (const org of [foreign.orgId, randomUUID()]) {
      const res = await send(admin, [newDepartment(randomUUID(), { org_id: org })])
      expect(res).toEqual(rejected('forbidden'))
    }
    const rows = await rejections(admin.id)
    expect(rows.map((row) => row.org_id)).toEqual([null, null])
    expect(rows[0]!.message).toBe(rows[1]!.message)
    expect(await sql`select from departments where org_id = ${foreign.orgId}`).toHaveLength(1)
  })

  it('is not revealed by reusing one of its ids', async () => {
    const res = await send(admin, [newDepartment(foreign.departmentId)])
    expect(res).toEqual(rejected('invalid'))
    const department = await addDepartment(orgId)
    expect(await send(admin, [addTo(department, admin.membershipId, foreign.linkId)])).toEqual(
      rejected('invalid'),
    )
    await send(admin, [newDepartment(randomUUID(), { name: '' })])
    const messages = (await rejections(admin.id)).map((row) => row.message)
    expect(new Set(messages).size).toBe(1)
  })

  it('cannot take a row over by changing org_id', async () => {
    const both = await addMember(orgId, 'admin')
    await sql`insert into memberships (id, org_id, user_id, role)
      values (${randomUUID()}, ${foreign.orgId}, ${both.id}, 'admin')`
    const id = await addDepartment(orgId)
    const move = op('PATCH', 'departments', id, { org_id: foreign.orgId })
    expect(await send(both, [move])).toEqual(rejected('invalid'))
    expect(await send(both, [newDepartment(id, { org_id: foreign.orgId })])).toEqual(
      rejected('invalid'),
    )
    // The same company is fine.
    expect(await send(both, [op('PATCH', 'departments', id, { org_id: orgId })])).toEqual(applied)
  })
})

describe('permissions', () => {
  it.each(['finance', 'member', 'guest'] as const)('keep %s out of the structure', async (role) => {
    const actor = await addMember(orgId, role)
    const department = await addDepartment(orgId)
    const linkId = await link(department, actor.membershipId)
    for (const each of [
      newDepartment(randomUUID()),
      op('PATCH', 'departments', department, { name: 'Mine' }),
      addTo(department, actor.membershipId),
      op('DELETE', 'department_members', linkId),
      op('PATCH', 'memberships', actor.membershipId, { title: 'Boss' }),
      op('PATCH', 'orgs', orgId, { name: 'Mine' }),
    ]) {
      expect(await send(actor, [each]), JSON.stringify(each)).toEqual(rejected('forbidden'))
    }
  })

  it('let HR edit the structure but not the company', async () => {
    const hr = await addMember(orgId, 'hr')
    const id = randomUUID()
    const manager = { manager_membership_id: hr.membershipId }
    const ops = [newDepartment(id), op('PATCH', 'memberships', admin.membershipId, manager)]
    expect(await send(hr, ops)).toEqual(applied)
    expect(await send(hr, [op('PATCH', 'orgs', orgId, { name: 'X' })])).toEqual(
      rejected('forbidden'),
    )
  })

  it('end with the membership', async () => {
    const former = await addMember(orgId, 'admin', 'deactivated')
    expect(await send(former, [newDepartment(randomUUID())])).toEqual(rejected('forbidden'))
    const patch = op('PATCH', 'orgs', orgId, { name: 'Mine' })
    expect(await send(former, [patch])).toEqual(rejected('not_found'))
    expect((await rejections(former.id)).map((row) => row.org_id)).toEqual([null, null])
  })

  it('let everyone edit their own profile, and only that', async () => {
    const loner = await createUser(uniqueEmail())
    const change = { full_name: ' Sara ', timezone: 'Asia/Karachi', avatar_path: null }
    expect(await send(loner, [op('PATCH', 'profiles', loner.id, change)])).toEqual(applied)
    expect(await sql`select full_name, timezone from profiles where id = ${loner.id}`).toMatchObject([
      { full_name: 'Sara', timezone: 'Asia/Karachi' },
    ])
    const colleague = await addMember(orgId, 'member')
    expect(await send(admin, [op('PATCH', 'profiles', colleague.id, change)])).toEqual(
      rejected('not_found'),
    )
  })

  it.each([
    ['PUT', 'orgs'],
    ['PUT', 'memberships'],
    ['PUT', 'profiles'],
    ['PUT', 'write_rejections'],
    ['DELETE', 'orgs'],
    ['DELETE', 'memberships'],
    ['DELETE', 'profiles'],
    ['DELETE', 'departments'],
    ['DELETE', 'write_rejections'],
  ] as const)('never include %s of %s', async (kind, table) => {
    const id = { orgs: orgId, memberships: admin.membershipId, profiles: admin.id }[table as string]
    expect(await send(admin, [op(kind, table, id ?? (await addDepartment(orgId)), {})])).toEqual(
      rejected('forbidden'),
    )
  })
})

describe('rules', () => {
  it('refuse cycles and trees that are too deep', async () => {
    const ids = Array.from({ length: 7 }, () => randomUUID())
    const chain = ids.map((id, i) => newDepartment(id, { parent_id: ids[i - 1] ?? null }))
    expect(await send(admin, chain)).toEqual(rejected('too_deep'))
    expect(await send(admin, chain.slice(0, 6))).toEqual(applied)
    expect(await send(admin, [op('PATCH', 'departments', ids[0]!, { parent_id: ids[2] })])).toEqual(
      rejected('cycle'),
    )
  })

  it('refuse the second of two people made each other’s manager offline', async () => {
    const other = await addMember(orgId, 'admin')
    const manage = (id: string, manager: string) =>
      op('PATCH', 'memberships', id, { manager_membership_id: manager })
    const results = await overlap(orgId, 2, () =>
      Promise.all([
        send(admin, [manage(admin.membershipId, other.membershipId)]),
        send(other, [manage(other.membershipId, admin.membershipId)]),
      ]),
    )
    expect(results).toContainEqual(applied)
    expect(results).toContainEqual(rejected('cycle'))
  })
})

describe('the rules that the app also checks', () => {
  const archived_at = '2026-12-25T10:00:00.000Z'

  it('a department with open ones inside is not archived, until they are', async () => {
    const parent = await addDepartment(orgId)
    const child = randomUUID()
    expect(await send(admin, [newDepartment(child, { parent_id: parent })])).toEqual(applied)
    const [archiveParent, archiveChild] = [parent, child].map((id) => op('PATCH', 'departments', id, { archived_at }))
    expect(await send(admin, [archiveParent])).toEqual(rejected('has_departments'))
    expect((await department(parent))!.archived_at).toBeNull()
    expect(await send(admin, [archiveChild, archiveParent])).toEqual(applied)
  })

  it('somebody deactivated becomes no lead, member or manager, but can stay one', async () => {
    const gone = await addMember(orgId, 'member', 'deactivated')
    const id = await addDepartment(orgId)
    const { membershipId } = gone
    for (const each of [
      op('PATCH', 'departments', id, { lead_membership_id: membershipId }),
      newDepartment(randomUUID(), { lead_membership_id: membershipId }),
      addTo(id, membershipId),
      op('PATCH', 'memberships', admin.membershipId, { manager_membership_id: membershipId }),
    ]) {
      expect(await send(admin, [each])).toEqual(rejected('deactivated'))
    }
    const old = await link(id, admin.membershipId)
    expect(await send(admin, [op('PATCH', 'department_members', old, { membership_id: membershipId })])).toEqual(
      rejected('deactivated'),
    )
    await sql`update departments set lead_membership_id = ${membershipId} where id = ${id}`
    await sql`update memberships set manager_membership_id = ${membershipId} where id = ${admin.membershipId}`
    expect(
      await send(admin, [
        op('PATCH', 'departments', id, { name: 'Renamed', lead_membership_id: membershipId }),
        op('PATCH', 'memberships', admin.membershipId, { title: 'Boss', manager_membership_id: membershipId }),
      ]),
    ).toEqual(applied)
  })
})

describe('archived departments', () => {
  const archive = (id: string) =>
    op('PATCH', 'departments', id, { archived_at: '2026-12-25T10:00:00.000Z' })

  it('take no new people: the addition is refused and reported to its author', async () => {
    const id = await addDepartment(orgId)
    const hr = await addMember(orgId, 'hr')
    expect(await send(admin, [archive(id)])).toEqual(applied)
    expect((await department(id))!.archived_at).toEqual(new Date('2026-12-25T10:00:00Z'))

    expect(await send(hr, [addTo(id, hr.membershipId)])).toEqual(rejected('archived'))
    expect(await sql`select from department_members where department_id = ${id}`).toHaveLength(0)
    expect(await rejections(hr.id)).toMatchObject([{ reason_code: 'archived', org_id: orgId }])
    expect(await rejections(admin.id)).toHaveLength(0)
  })

  it('refuse the addition too when both arrive at once', async () => {
    const id = await addDepartment(orgId)
    const hr = await addMember(orgId, 'hr')
    const results = await overlap(orgId, 2, async () => {
      const first = send(admin, [archive(id)])
      await vi.waitFor(async () => {
        const waiting = await sql`select from pg_stat_activity
          where wait_event = 'advisory' and query like '%lock_org%'`
        expect(waiting.length).toBeGreaterThan(0)
      })
      return Promise.all([first, send(hr, [addTo(id, hr.membershipId)])])
    })
    expect(results).toEqual([applied, rejected('archived')])
  })

  it('take no moved people or departments', async () => {
    const [from, to] = [await addDepartment(orgId), await addDepartment(orgId)]
    const linkId = await link(from, admin.membershipId)
    await send(admin, [archive(to)])
    for (const each of [
      op('PATCH', 'department_members', linkId, { department_id: to }),
      op('PATCH', 'departments', from, { parent_id: to }),
      newDepartment(randomUUID(), { parent_id: to }),
    ]) {
      expect(await send(admin, [each])).toEqual(rejected('archived'))
    }
  })

  it('still let people out, and can be opened again', async () => {
    const id = await addDepartment(orgId)
    const linkId = await link(id, admin.membershipId)
    await send(admin, [archive(id)])
    expect(await send(admin, [op('DELETE', 'department_members', linkId)])).toEqual(applied)
    expect(await send(admin, [op('PATCH', 'departments', id, { archived_at: null })])).toEqual(applied)
    expect(await send(admin, [addTo(id, admin.membershipId)])).toEqual(applied)
  })

  it('can be created as such', async () => {
    const id = randomUUID()
    expect(await send(admin, [newDepartment(id, { archived_at: '2026-12-25 10:00:00Z' })])).toEqual(
      applied,
    )
    expect((await department(id))!.archived_at).toEqual(new Date('2026-12-25T10:00:00Z'))
  })

  it.each([
    ['2024-02-29T23:30:00.123456+05:30', '2024-02-29T18:00:00.123Z'],
    ['2000-01-01 00:00:00+00', '2000-01-01T00:00:00Z'],
    ['2100-12-31T23:59:59Z', '2100-12-31T23:59:59Z'],
  ])('accept the date %s', async (date, stored) => {
    const id = await addDepartment(orgId)
    const patch = op('PATCH', 'departments', id, { archived_at: date })
    expect(await send(admin, [patch])).toEqual(applied)
    expect((await department(id))!.archived_at).toEqual(new Date(stored))
  })
})

describe('changes that already happened', () => {
  it('are accepted: the same rows put again, even into a department archived since', async () => {
    const id = randomUUID()
    const child = randomUUID()
    const put = [
      newDepartment(id),
      newDepartment(child, { parent_id: id }),
      addTo(id, admin.membershipId),
    ]
    expect(await send(admin, put)).toEqual(applied)
    await sql`update departments set archived_at = now() where id = ${id}`
    expect(await send(admin, put.slice(1))).toEqual(applied)
  })

  it('are accepted: a person two people added to the same department', async () => {
    const id = await addDepartment(orgId)
    expect(await send(admin, [addTo(id, admin.membershipId)])).toEqual(applied)
    expect(await send(admin, [addTo(id, admin.membershipId)])).toEqual(applied)
    expect(await sql`select from department_members where department_id = ${id}`).toHaveLength(1)
  })

  it('are accepted: a person two people removed', async () => {
    const hr = await addMember(orgId, 'hr')
    const linkId = await link(await addDepartment(orgId), hr.membershipId)
    const remove = op('DELETE', 'department_members', linkId)
    expect(await send(admin, [remove])).toEqual(applied)
    expect(await send(hr, [remove])).toEqual(applied)
    // Others learn nothing about it.
    expect(await send(foreign.admin, [remove])).toEqual(rejected('not_found'))
    const member = await addMember(orgId, 'member')
    expect(await send(member, [remove])).toEqual(rejected('not_found'))
  })
})

describe('dismissing a rejection', () => {
  it('works for its author only', async () => {
    await send(admin, [newDepartment(randomUUID(), { name: '' })])
    const [row] = await rejections(admin.id)
    const dismiss = op('PATCH', 'write_rejections', row!.id, { dismissed_at: '2026-12-25T10:00:00Z' })
    expect(await send(foreign.admin, [dismiss])).toEqual(rejected('not_found'))
    expect((await rejections(admin.id))[0]!.dismissed_at).toBeNull()
    expect(await send(admin, [dismiss])).toEqual(applied)
    expect((await rejections(admin.id))[0]!.dismissed_at).toEqual(new Date('2026-12-25T10:00:00Z'))
    const forge = op('PATCH', 'write_rejections', row!.id, { message: 'x' })
    expect(await send(admin, [forge])).toEqual(rejected('unknown_field'))
  })
})
