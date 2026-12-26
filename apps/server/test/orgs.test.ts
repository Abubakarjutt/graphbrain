import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { testApp } from './helpers/app'
import { createUser, sql, uniqueEmail } from './helpers/db'

afterAll(() => sql.end())

const { call } = testApp()
const company = (change: Record<string, unknown> = {}) => {
  const id = randomUUID()
  return { id, name: 'Acme', slug: `acme-${id}`, timezone: 'Asia/Karachi', currency: 'PKR', ...change }
}
const orgExists = async (id: string) =>
  (await sql`select from orgs where id = ${id}`).length > 0

let user: Awaited<ReturnType<typeof createUser>>
beforeEach(async () => {
  user = await createUser(uniqueEmail())
})

describe('POST /orgs', () => {
  it('creates the company with the caller as its admin', async () => {
    const body = company({ name: '  Acme  ' })
    const res = await call('POST', '/orgs', user.token, body)
    expect(res).toEqual({
      status: 201,
      body: { orgId: body.id, membershipId: expect.any(String) },
    })
    const [org] = await sql`select id, name, slug, timezone, currency from orgs where id = ${body.id}`
    expect(org).toEqual({ ...body, name: 'Acme' })
    const members = await sql`select id, user_id, role, status from memberships where org_id = ${body.id}`
    expect([...members]).toEqual([
      { id: res.body.membershipId, user_id: user.id, role: 'admin', status: 'active' },
    ])
    const actors = await sql`select distinct actor_id from audit_events where org_id = ${body.id}`
    expect([...actors]).toEqual([{ actor_id: user.id }])
  })

  it('leaves no company behind when the admin cannot be added', async () => {
    // A valid token whose user is gone: the company row works, the membership does not.
    await sql`delete from auth.users where id = ${user.id}`
    const body = company()
    const res = await call('POST', '/orgs', user.token, body)
    expect(res).toMatchObject({ status: 401, body: { code: 'unauthorized' } })
    expect(await orgExists(body.id)).toBe(false)
  })

  it("refuses another company's slug", async () => {
    const first = company()
    await call('POST', '/orgs', user.token, first)
    const second = company({ slug: first.slug })
    const other = await createUser(uniqueEmail())
    const res = await call('POST', '/orgs', other.token, second)
    expect(res).toMatchObject({ status: 409, body: { code: 'slug_taken' } })
    expect(await orgExists(second.id)).toBe(false)
  })

  it('refuses an id in use and gives the caller no access to that company', async () => {
    const first = company()
    await call('POST', '/orgs', user.token, first)
    const other = await createUser(uniqueEmail())
    const res = await call('POST', '/orgs', other.token, company({ id: first.id }))
    expect(res).toMatchObject({ status: 409, body: { code: 'conflict' } })
    expect(await sql`select from memberships where org_id = ${first.id}`).toHaveLength(1)
  })

  it.each([
    ['id', 'x'],
    ['name', '   '],
    ['name', 'a'.repeat(121)],
    ['name', 'Ac\u0000me'],
    ['slug', 'Not A Slug'],
    ['timezone', 'UTC\u0000'],
    ['timezone', 'Mars/Base'],
    ['currency', 'rupees'],
    ['role', 'admin'],
  ])('refuses %s = %j', async (key, value) => {
    const body = company({ [key]: value })
    const res = await call('POST', '/orgs', user.token, body)
    expect(res).toEqual({ status: 400, body: { code: 'invalid', message: expect.any(String) } })
    if (key !== 'id') expect(await orgExists(body.id)).toBe(false)
  })
})
