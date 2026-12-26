import { randomUUID } from 'node:crypto'
import { MAX_DEPARTMENT_DEPTH, nameSchema } from '@graphbrain/domain'
import type { ReservedSql, Sql, TransactionSql } from 'postgres'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { as, withClaims } from './helpers/as'
import { createOrg, createUser, sql, uniqueEmail } from './helpers/db'

type Db = Sql | TransactionSql | ReservedSql

afterAll(() => sql.end())

// Every test gets its own company, so order and leftover rows do not matter.
let admin: { id: string; email: string }
let orgId: string
let adminMembership: string

beforeEach(async () => {
  admin = await createUser(uniqueEmail('admin'))
  ;({ orgId, membershipId: adminMembership } = await createOrg(admin.id))
})

async function addMember(role = 'member', org = orgId) {
  const user = await createUser(uniqueEmail(role))
  const id = randomUUID()
  await sql`insert into memberships (id, org_id, user_id, role)
    values (${id}, ${org}, ${user.id}, ${role})`
  return { id, userId: user.id }
}

async function addDepartment(parentId: string | null = null, org = orgId, db: Db = sql) {
  const id = randomUUID()
  await db`insert into departments (id, org_id, name, parent_id)
    values (${id}, ${org}, 'Department', ${parentId})`
  return id
}

/** Departments nested one under the other, top first. */
async function addChain(length: number) {
  const ids: string[] = []
  for (let i = 0; i < length; i++) ids.push(await addDepartment(ids.at(-1) ?? null))
  return ids
}

const setManager = (id: string, manager: string | null, db: Db = sql) =>
  db`update memberships set manager_membership_id = ${manager} where id = ${id}`
const move = (id: string, parent: string | null, db: Db = sql) =>
  db`update departments set parent_id = ${parent} where id = ${id}`
const demote = (id: string, db: Db = sql) =>
  db`update memberships set role = 'member' where id = ${id}`

const rule = (message: string) => ({ code: 'P0001', message })
const foreignKey = { code: '23503' }
const checkFailed = { code: '23514' }

/**
 * Runs `first` and `second` in two open transactions on two connections, then
 * commits both. `then` is more work for the first, once the second is under way.
 * Returns the error of the second, or null if it went through.
 */
async function race(
  first: (db: Db) => Promise<unknown>,
  second: (db: Db) => Promise<unknown>,
  then?: (db: Db) => Promise<unknown>,
) {
  const a = await sql.reserve()
  const b = await sql.reserve()
  try {
    const [{ pid }] = (await b`select pg_backend_pid() as pid`) as unknown as [{ pid: number }]
    await a`begin`
    await b`begin`
    await first(a)
    let settled = false
    const outcome = second(b).then(
      () => null,
      (error: unknown) => error,
    )
    void outcome.then(() => (settled = true))
    // Wait until the second is either finished or queued behind the first.
    for (;;) {
      const [row] = await sql`select wait_event_type from pg_stat_activity where pid = ${pid}`
      if (settled || row?.wait_event_type === 'Lock') break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await then?.(a)
    await a`commit`
    const error = await outcome
    await b`commit` // rolls back if the second failed
    return error
  } finally {
    await a`rollback`
    await b`rollback`
    a.release()
    b.release()
  }
}

describe('line managers', () => {
  it('refuses a person as their own manager', async () => {
    await expect(setManager(adminMembership, adminMembership)).rejects.toMatchObject(rule('cycle'))
  })

  it('refuses a longer cycle and allows an ordinary change', async () => {
    const b = await addMember()
    const c = await addMember()
    await setManager(b.id, adminMembership)
    await setManager(c.id, b.id)
    await expect(setManager(adminMembership, c.id)).rejects.toMatchObject(rule('cycle'))
    await setManager(c.id, adminMembership)
    await setManager(b.id, null)
  })

  it('refuses a cycle made by one statement', async () => {
    const b = await addMember()
    const c = await addMember()
    await expect(
      sql`update memberships set manager_membership_id = case id when ${b.id}::uuid then ${c.id}::uuid else ${b.id}::uuid end
        where id in (${b.id}, ${c.id})`,
    ).rejects.toMatchObject(rule('cycle'))
  })

  it('refuses the second of two simultaneous changes that form a cycle', async () => {
    const b = await addMember()
    const c = await addMember()
    const error = await race(
      (db) => setManager(b.id, c.id, db),
      (db) => setManager(c.id, b.id, db),
    )
    expect(error).toMatchObject(rule('cycle'))
  })
})

describe('department tree', () => {
  it('refuses a department under itself or under its own descendant', async () => {
    const [top, , bottom] = await addChain(3)
    await expect(move(top!, top!)).rejects.toMatchObject(rule('cycle'))
    await expect(move(top!, bottom!)).rejects.toMatchObject(rule('cycle'))
  })

  it('reports a cycle, not the depth, when a move breaks both rules', async () => {
    const chain = await addChain(MAX_DEPARTMENT_DEPTH)
    await expect(move(chain[0]!, chain.at(-1)!)).rejects.toMatchObject(rule('cycle'))
  })

  it('refuses the second of two simultaneous moves that form a cycle', async () => {
    const x = await addDepartment()
    const y = await addDepartment()
    const error = await race(
      (db) => move(x, y, db),
      (db) => move(y, x, db),
    )
    expect(error).toMatchObject(rule('cycle'))
  })

  it('allows the deepest level and refuses one more', async () => {
    const chain = await addChain(MAX_DEPARTMENT_DEPTH)
    await expect(addDepartment(chain.at(-1)!)).rejects.toMatchObject(rule('too_deep'))
  })

  it('counts the whole subtree when it moves', async () => {
    const chain = await addChain(MAX_DEPARTMENT_DEPTH - 1)
    const root = await addDepartment()
    const child = await addDepartment(root)
    await expect(move(root, chain.at(-1)!)).rejects.toMatchObject(rule('too_deep'))
    await move(root, chain.at(-2)!)
    await expect(addDepartment(child)).rejects.toMatchObject(rule('too_deep'))
  })

  it('refuses the second of two simultaneous changes that nest too deep', async () => {
    const chain = await addChain(MAX_DEPARTMENT_DEPTH - 1)
    const root = await addDepartment()
    const error = await race(
      (db) => move(root, chain.at(-1)!, db),
      (db) => addDepartment(root, orgId, db),
    )
    expect(error).toMatchObject(rule('too_deep'))
  })
})

describe('company boundaries', () => {
  let otherOrg: string
  let otherMember: string
  let otherDepartment: string

  beforeEach(async () => {
    const other = await createOrg((await createUser(uniqueEmail('other'))).id)
    otherOrg = other.orgId
    otherMember = other.membershipId
    otherDepartment = await addDepartment(null, otherOrg)
  })

  it('refuses a manager from another company', async () => {
    await expect(setManager(adminMembership, otherMember)).rejects.toMatchObject(foreignKey)
  })

  it('refuses a parent department or a lead from another company', async () => {
    const department = await addDepartment()
    await expect(move(department, otherDepartment)).rejects.toMatchObject(foreignKey)
    await expect(
      sql`update departments set lead_membership_id = ${otherMember} where id = ${department}`,
    ).rejects.toMatchObject(foreignKey)
  })

  it('refuses a department member when either side is from another company', async () => {
    const department = await addDepartment()
    const add = (departmentId: string, membershipId: string) =>
      sql`insert into department_members (id, org_id, department_id, membership_id)
        values (${randomUUID()}, ${orgId}, ${departmentId}, ${membershipId})`
    await expect(add(department, otherMember)).rejects.toMatchObject(foreignKey)
    await expect(add(otherDepartment, adminMembership)).rejects.toMatchObject(foreignKey)
    await add(department, adminMembership)
  })

  it('refuses an invitation to a department of another company', async () => {
    await expect(
      sql`insert into invitations (id, org_id, email, role, department_id, token_hash, expires_at)
        values (${randomUUID()}, ${orgId}, 'a@example.com', 'member', ${otherDepartment}, ${randomUUID()}, now())`,
    ).rejects.toMatchObject(foreignKey)
  })

  it('refuses to move a row to another company, or a membership to another person', async () => {
    const department = await addDepartment()
    const member = await addMember()
    await expect(
      sql`update departments set org_id = ${otherOrg} where id = ${department}`,
    ).rejects.toMatchObject(rule('invalid'))
    await expect(
      sql`update memberships set org_id = ${otherOrg} where id = ${member.id}`,
    ).rejects.toMatchObject(rule('invalid'))
    const stranger = await createUser(uniqueEmail('stranger'))
    await expect(
      sql`update memberships set user_id = ${stranger.id} where id = ${member.id}`,
    ).rejects.toMatchObject(rule('invalid'))
  })

  it('refuses to change the id of a row', async () => {
    const department = await addDepartment()
    const member = await addMember()
    const link = randomUUID()
    await sql`insert into department_members (id, org_id, department_id, membership_id)
      values (${link}, ${orgId}, ${await addDepartment()}, ${adminMembership})`
    const invitation = randomUUID()
    await sql`insert into invitations (id, org_id, email, role, token_hash, expires_at)
      values (${invitation}, ${orgId}, 'a@example.com', 'member', ${randomUUID()}, now())`
    const [rejection] = await sql`insert into write_rejections
      (user_id, org_id, client_tx_id, reason_code, message, payload)
      values (${admin.id}, ${orgId}, ${randomUUID()}, 'forbidden', 'No', '{}') returning id`
    for (const [table, id] of [
      ['departments', department],
      ['memberships', member.id],
      ['department_members', link],
      ['invitations', invitation],
      ['write_rejections', rejection!.id as string],
    ] as const) {
      await expect(
        sql`update ${sql(table)} set id = ${randomUUID()} where id = ${id}`,
        table,
      ).rejects.toMatchObject(rule('invalid'))
    }
  })

  it('refuses a membership for a user without a profile', async () => {
    await expect(
      sql`insert into memberships (id, org_id, user_id, role)
        values (${randomUUID()}, ${orgId}, ${randomUUID()}, 'member')`,
    ).rejects.toMatchObject(foreignKey)
  })
})

describe('the last admin', () => {
  it('cannot be demoted, deactivated or deleted', async () => {
    await addMember('hr')
    await expect(demote(adminMembership)).rejects.toMatchObject(rule('last_admin'))
    await expect(
      sql`update memberships set status = 'deactivated' where id = ${adminMembership}`,
    ).rejects.toMatchObject(rule('last_admin'))
    await expect(
      sql`delete from memberships where id = ${adminMembership}`,
    ).rejects.toMatchObject(rule('last_admin'))
  })

  it('does not count a deactivated admin or an admin of another company', async () => {
    const second = await addMember('admin')
    await sql`update memberships set status = 'deactivated' where id = ${second.id}`
    await createOrg(second.userId)
    await expect(demote(adminMembership)).rejects.toMatchObject(rule('last_admin'))
  })

  it('can step down once there is another active admin', async () => {
    await addMember('admin')
    await demote(adminMembership)
  })

  it('refuses to demote every admin in one statement', async () => {
    await addMember('admin')
    await expect(
      sql`update memberships set role = 'member' where org_id = ${orgId}`,
    ).rejects.toMatchObject(rule('last_admin'))
  })

  it('refuses the second of two admins demoting each other at the same time', async () => {
    const second = await addMember('admin')
    const error = await race(
      (db) => demote(second.id, db),
      (db) => demote(adminMembership, db),
    )
    expect(error).toMatchObject(rule('last_admin'))
  })
})

describe('deactivated_at', () => {
  const read = async (id: string) =>
    (await sql`select deactivated_at from memberships where id = ${id}`)[0]!.deactivated_at as Date | null

  it('follows the status, whatever a writer puts there', async () => {
    const { id } = await addMember()
    expect(await read(id)).toBeNull()
    await sql`update memberships set status = 'deactivated', deactivated_at = '2000-01-01' where id = ${id}`
    const at = await read(id)
    expect(Math.abs(at!.getTime() - Date.now())).toBeLessThan(60_000)
    await sql`update memberships set title = 'Former', deactivated_at = null where id = ${id}`
    expect(await read(id)).toEqual(at)
    await sql`update memberships set status = 'active' where id = ${id}`
    expect(await read(id)).toBeNull()
  })

  it('is the moment of the change, not the start of its transaction', async () => {
    const { id } = await addMember()
    const [row] = await sql.begin(async (tx) => {
      await tx`select pg_sleep(0.05)`
      return tx`update memberships set status = 'deactivated' where id = ${id}
        returning deactivated_at > now() + interval '40 ms' as later`
    })
    expect(row).toEqual({ later: true })
  })
})

describe('department_people', () => {
  /** Each link of the company with the membership it should carry, and what is stored. */
  async function expectCopies(count: number) {
    const want = await sql`select dm.id as link, dm.department_id, m.id as membership_id,
        to_jsonb(m) - 'id' - 'deactivated_at' as membership
      from department_members dm join memberships m on m.id = dm.membership_id
      where dm.org_id = ${orgId} order by dm.id`
    const got = await sql`select id as link, department_id, membership_id,
        to_jsonb(p) - 'id' - 'department_id' - 'membership_id' as membership
      from department_people p where org_id = ${orgId} order by id`
    expect(want).toHaveLength(count)
    expect([...got]).toEqual([...want])
  }
  const link = async (department: string, membership: string, db: Db = sql) => {
    const id = randomUUID()
    await db`insert into department_members (id, org_id, department_id, membership_id)
      values (${id}, ${orgId}, ${department}, ${membership})`
    return id
  }

  it('follows links, memberships and profiles', async () => {
    const [a, b] = [await addDepartment(), await addDepartment()]
    const [person, other] = [await addMember(), await addMember()]
    const first = await link(a, person.id)
    await link(b, person.id)
    await expectCopies(2)
    await sql`update memberships set title = 'Designer', role = 'hr', manager_membership_id = ${adminMembership}
      where id = ${person.id}`
    await expectCopies(2)
    await sql`update profiles set full_name = 'Sara Khan', timezone = 'Asia/Karachi' where id = ${person.userId}`
    await expectCopies(2)
    await sql`update department_members set membership_id = ${other.id} where id = ${first}`
    await expectCopies(2)
    await sql`update memberships set status = 'deactivated' where org_id = ${orgId} and id <> ${adminMembership}`
    await expectCopies(2)
    await sql`delete from department_members where id = ${first}`
    await expectCopies(1)
  })

  it('misses nothing when a person changes while they are added', async () => {
    const department = await addDepartment()
    const [one, two] = [await addMember(), await addMember()]
    const rename = (id: string, db: Db) => db`update memberships set title = 'New' where id = ${id}`
    expect(await race((db) => rename(one.id, db), (db) => link(department, one.id, db))).toBeNull()
    expect(await race((db) => link(department, two.id, db), (db) => rename(two.id, db))).toBeNull()
    await expectCopies(2)
    const titles = await sql`select title from department_people where org_id = ${orgId}`
    expect([...titles]).toEqual([{ title: 'New' }, { title: 'New' }])
  })

  // The email change is what Supabase Auth does. It does not try again after an error.
  type Someone = { id: string; userId: string }
  const changes: Record<string, (person: Someone, db: Db) => Promise<unknown>> = {
    'a new title': ({ id }, db) => db`update memberships set title = 'New' where id = ${id}`,
    'a new account email': ({ userId }, db) =>
      db`update auth.users set email = ${uniqueEmail('new')} where id = ${userId}`,
  }
  const replace = (id: string, by: Someone, db: Db) =>
    db`update department_members set membership_id = ${by.id} where id = ${id}`
  const remove = (id: string, db: Db) => db`delete from department_members where id = ${id}`

  describe.each(Object.entries(changes))('%s of a person', (_, change) => {
    let old: Someone
    let other: Someone
    let id: string
    beforeEach(async () => {
      ;[old, other] = [await addMember(), await addMember()]
      id = await link(await addDepartment(), old.id)
    })
    const changing = (person: () => Someone) => (db: Db) => change(person(), db)

    it.each([
      ['who is being replaced', () => old],
      ['who takes the place', () => other],
    ])('%s', async (_who, person) => {
      expect(await race((db) => replace(id, other, db), changing(person))).toBeNull()
      await expectCopies(1)
      await replace(id, old, sql)
      expect(await race(changing(person), (db) => replace(id, other, db))).toBeNull()
      await expectCopies(1)
      const [copy] = await sql`select membership_id from department_people where id = ${id}`
      expect(copy).toEqual({ membership_id: other.id })
    })

    it('who is being removed', async () => {
      expect(await race((db) => remove(id, db), changing(() => old))).toBeNull()
      await expectCopies(0)
      id = await link(await addDepartment(), old.id)
      expect(await race(changing(() => old), (db) => remove(id, db))).toBeNull()
      await expectCopies(0)
    })

    it('who is being removed from two departments, without a deadlock', async () => {
      const second = await link(await addDepartment(), old.id)
      const again = async () => {
        await sql`delete from department_members where org_id = ${orgId}`
        return [await link(await addDepartment(), old.id), await link(await addDepartment(), old.id)]
      }
      // The change goes through the copies in some order, so remove them in both.
      expect(
        await race((db) => remove(id, db), changing(() => old), (db) => remove(second, db)),
      ).toBeNull()
      const [x, y] = await again()
      expect(await race((db) => remove(y!, db), changing(() => old), (db) => remove(x!, db))).toBeNull()
      await expectCopies(0)
    })
  })
})

describe('department_closure', () => {
  /** What the closure should be, worked out from parent_id. Includes each department itself. */
  async function expectClosure(parents: Record<string, string | null>) {
    const expected: string[] = []
    for (const id of Object.keys(parents)) {
      for (let at: string | null = id; at !== null; at = parents[at] ?? null) {
        expected.push(`${at}>${id}`)
      }
    }
    const rows = await sql`select ancestor_id, descendant_id from department_closure
      where org_id = ${orgId}`
    expect(rows.map((r) => `${r.ancestor_id}>${r.descendant_id}`).sort()).toEqual(expected.sort())
  }

  it('follows insert, subtree moves, archive and delete', async () => {
    const a = await addDepartment()
    const b = await addDepartment(a)
    const c = await addDepartment(b)
    const d = await addDepartment(c)
    const x = await addDepartment()
    await expectClosure({ [a]: null, [b]: a, [c]: b, [d]: c, [x]: null })

    await move(b, x)
    await expectClosure({ [a]: null, [b]: x, [c]: b, [d]: c, [x]: null })

    await move(c, null)
    await expectClosure({ [a]: null, [b]: x, [c]: null, [d]: c, [x]: null })

    // Archiving hides a department but does not change where it sits.
    await sql`update departments set archived_at = now() where id = ${c}`
    await expectClosure({ [a]: null, [b]: x, [c]: null, [d]: c, [x]: null })

    await sql`delete from departments where id = ${d}`
    await expectClosure({ [a]: null, [b]: x, [c]: null, [x]: null })
  })

  it('is right when one statement inserts children before their parent', async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
    await sql`insert into departments (id, org_id, name, parent_id) values
      (${c}, ${orgId}, 'C', ${b}), (${b}, ${orgId}, 'B', ${a}), (${a}, ${orgId}, 'A', null)`
    await expectClosure({ [a]: null, [b]: a, [c]: b })
  })
})

describe('profiles', () => {
  const copies = (userId: string) =>
    sql`select full_name, email, avatar_path, timezone from memberships where user_id = ${userId}`

  it('exist for every new auth user', async () => {
    const [profile] = await sql`select * from profiles where id = ${admin.id}`
    expect(profile).toMatchObject({ email: admin.email, full_name: admin.email.split('@')[0] })
  })

  // This runs inside sign-up, so no input may make it fail.
  it.each([
    [{ full_name: '\u00a0 Sara Khan\n' }, 'sara@example.com', 'Sara Khan'],
    [{ full_name: ' \t\u00a0' }, 'sara@example.com', 'sara'],
    [{ full_name: `${'\u00a0'.repeat(130)}${'a'.repeat(130)}` }, 'a@b.c', 'a'.repeat(120)],
    [null, '\u00a0@example.com', 'New user'],
    [null, null, undefined],
  ])('get a valid name from metadata %j and email %j', async (metadata, email, expected) => {
    const id = randomUUID()
    await sql.begin(async (tx) => {
      await tx`insert into auth.users (id, email, raw_user_meta_data)
        values (${id}, ${email}, ${metadata && tx.json(metadata)})`
      const [profile] = await tx`select full_name from profiles where id = ${id}`
      expect(profile?.full_name).toBe(expected)
      await tx`delete from auth.users where id = ${id}` // the emails are fixed
    })
  })

  it('reach a membership created while the profile is changing', async () => {
    const user = await createUser(uniqueEmail())
    const error = await race(
      (db) => db`update profiles set full_name = 'Renamed' where id = ${user.id}`,
      (db) => db`insert into memberships (id, org_id, user_id, role)
        values (${randomUUID()}, ${orgId}, ${user.id}, 'member')`,
    )
    expect(error).toBeNull()
    expect((await copies(user.id))[0]!.full_name).toBe('Renamed')
  })

  it('are copied to every membership of that user, and only theirs', async () => {
    const second = await createOrg(admin.id)
    const bystander = await addMember()
    await sql`update profiles set full_name = 'Sara Khan', avatar_path = 'a.png', timezone = 'Asia/Karachi'
      where id = ${admin.id}`
    const expected = {
      full_name: 'Sara Khan',
      email: admin.email,
      avatar_path: 'a.png',
      timezone: 'Asia/Karachi',
    }
    expect([...(await copies(admin.id))]).toEqual([expected, expected])
    expect(second.orgId).not.toBe(orgId)
    expect((await copies(bystander.userId))[0]!.full_name).not.toBe('Sara Khan')
  })

  it('win over a copy written directly to the membership', async () => {
    const [before] = await copies(admin.id)
    await sql`update memberships set full_name = 'Impostor', email = 'x@example.com'
      where id = ${adminMembership}`
    expect((await copies(admin.id))[0]).toEqual(before)
  })

  const setStatus = (id: string, status: string, db: Db = sql) =>
    db`update memberships set status = ${status} where id = ${id}`

  it('stop reaching a membership once it is deactivated, until it is active again', async () => {
    const member = await addMember()
    const home = await createOrg(member.userId)
    const copyIn = async (id: string) =>
      (await sql`select full_name, email, avatar_path, timezone from memberships where id = ${id}`)[0]
    const before = await copyIn(member.id)
    await setStatus(member.id, 'deactivated')

    // As the person themselves, which is how a client reaches this.
    await as(
      member.userId,
      (tx) => tx`update profiles set full_name = 'Defaced', avatar_path = 'x.png',
        timezone = 'Asia/Karachi' where id = ${member.userId}`,
    )
    const email = uniqueEmail('changed')
    await sql`update auth.users set email = ${email} where id = ${member.userId}`
    const current = { full_name: 'Defaced', email, avatar_path: 'x.png', timezone: 'Asia/Karachi' }
    expect(await copyIn(member.id)).toEqual(before)
    expect(await copyIn(home.membershipId)).toEqual(current)

    // Neither a direct write nor another change to the row lets it through.
    await sql`update memberships set full_name = 'Impostor', title = 'Left' where id = ${member.id}`
    expect(await copyIn(member.id)).toEqual(before)

    await setStatus(member.id, 'active')
    expect(await copyIn(member.id)).toEqual(current)
  })

  it('reach a membership reactivated while the profile is changing', async () => {
    const member = await addMember()
    await setStatus(member.id, 'deactivated')
    const error = await race(
      (db) => db`update profiles set full_name = 'Renamed' where id = ${member.userId}`,
      (db) => setStatus(member.id, 'active', db),
    )
    expect(error).toBeNull()
    expect((await copies(member.userId))[0]!.full_name).toBe('Renamed')
  })

  it('follow a changed sign-in email', async () => {
    const email = uniqueEmail('changed')
    await sql`update auth.users set email = ${email} where id = ${admin.id}`
    expect((await copies(admin.id))[0]!.email).toBe(email)
  })
})

describe('names', () => {
  // Everything JavaScript's trim() removes, which is what nameSchema uses.
  const blanks = [
    ...['', ' ', '\t', '\n', '\v', '\f', '\r', '\u00a0', '\u1680', '\u2028', '\u2029'],
    ...['\u202f', '\u205f', '\u3000', '\ufeff', ' \t\n\u00a0 '],
    ...Array.from({ length: 11 }, (_, i) => String.fromCharCode(0x2000 + i)),
  ]

  it.each(['orgs', 'departments', 'profiles'])('of %s cannot be blank or too long', async (table) => {
    const department = await addDepartment()
    const id = { orgs: orgId, departments: department, profiles: admin.id }[table]!
    const column = table === 'profiles' ? 'full_name' : 'name'
    const rename = (name: string) =>
      sql`update ${sql(table)} set ${sql(column)} = ${name} where id = ${id}`

    for (const blank of blanks) {
      expect(nameSchema.safeParse(blank).success).toBe(false)
      await expect(rename(blank), JSON.stringify(blank)).rejects.toMatchObject(checkFailed)
    }
    await expect(rename('a'.repeat(121))).rejects.toMatchObject(checkFailed)
    await rename('a'.repeat(120))
    await rename('a')
    await rename('Zoë\u00a0Ops')
  })
})

describe('text a client can write', () => {
  it('limits a title to 120 characters', async () => {
    const setTitle = (title: string | null) =>
      sql`update memberships set title = ${title} where id = ${adminMembership}`
    await expect(setTitle('a'.repeat(121))).rejects.toMatchObject(checkFailed)
    await setTitle('a'.repeat(120))
    await setTitle(null)
  })

  it('accepts only a relative storage path as avatar', async () => {
    const setAvatar = (path: string | null) =>
      sql`update profiles set avatar_path = ${path} where id = ${admin.id}`
    for (const path of [
      ...['', ' ', '/a.png', '//evil.example/a.png', 'https://evil.example/a.png'],
      ...['javascript:alert(1)', ' data:image/png;base64,AA', '../a.png', 'a/../b.png', 'a//b.png'],
      ...['a\\b.png', 'a.png?x=1', 'a.png\n', 'a'.repeat(301)],
    ]) {
      await expect(setAvatar(path), JSON.stringify(path)).rejects.toMatchObject(checkFailed)
    }
    await setAvatar(`${admin.id}/avatar-1.v2.png`)
    await setAvatar('a'.repeat(300))
    await setAvatar(null)
  })

  it.each(['orgs', 'profiles'])('accepts only a real time zone in %s', async (table) => {
    const id = table === 'orgs' ? orgId : admin.id
    const setZone = (zone: string) =>
      sql`update ${sql(table)} set timezone = ${zone} where id = ${id}`
    const wrong = ['', 'Mars/Olympus', 'utc', 'FOO5', 'posix/UTC', 'Factory', 'a'.repeat(10_000)]
    for (const zone of wrong) {
      await expect(setZone(zone), zone.slice(0, 20)).rejects.toMatchObject(rule('invalid'))
    }
    // Old spellings included: some browsers still report them.
    for (const zone of ['Asia/Karachi', 'Asia/Calcutta', 'Europe/Kyiv', 'Etc/GMT+5', 'UTC']) {
      await setZone(zone)
    }
  })

  it('refuses a new company with an unknown time zone or currency', async () => {
    const add = (timezone: string, currency: string) =>
      sql`insert into orgs (id, name, slug, timezone, currency)
        values (${randomUUID()}, 'New', ${`test-${randomUUID()}`}, ${timezone}, ${currency})`
    await expect(add('Mars/Olympus', 'USD')).rejects.toMatchObject(rule('invalid'))
    await expect(add('UTC', 'usd')).rejects.toMatchObject(checkFailed)
  })

  it('never stops a sign-up, whatever its metadata says', async () => {
    const absurd = {
      full_name: `  javascript:\n${'😀'.repeat(5000)}`,
      timezone: 'Mars/Olympus'.repeat(1000),
      avatar_path: 'https://evil.example/a.png',
      title: 'a'.repeat(5000),
    }
    for (const metadata of [absurd, { full_name: { a: [1] }, timezone: 5 }, { full_name: '\n' }]) {
      const user = await createUser(uniqueEmail('absurd'), metadata)
      const [profile] = await sql`select * from profiles where id = ${user.id}`
      expect(profile).toMatchObject({ email: user.email, timezone: 'UTC', avatar_path: null })
      expect(profile!.full_name).not.toBe('')
    }
  })
})

describe('audit_events', () => {
  const eventsFor = (id: string, db: Db = sql) =>
    db`select * from audit_events where entity_id = ${id} order by at, action`

  it('records one event per membership and department change, with the actor', async () => {
    const user = await createUser(uniqueEmail())
    const rows = {
      memberships: {
        insert: (tx: Db, id: string) =>
          tx`insert into memberships (id, org_id, user_id, role) values (${id}, ${orgId}, ${user.id}, 'member')`,
        update: (tx: Db, id: string) => tx`update memberships set title = 'New' where id = ${id}`,
        remove: (tx: Db, id: string) => tx`delete from memberships where id = ${id}`,
        changed: { title: 'New' },
      },
      departments: {
        insert: (tx: Db, id: string) =>
          tx`insert into departments (id, org_id, name) values (${id}, ${orgId}, 'Old')`,
        update: (tx: Db, id: string) => tx`update departments set name = 'New' where id = ${id}`,
        remove: (tx: Db, id: string) => tx`delete from departments where id = ${id}`,
        changed: { name: 'New' },
      },
    }
    for (const [entity, steps] of Object.entries(rows)) {
      const id = randomUUID()
      const common = { org_id: orgId, actor_id: admin.id, entity, entity_id: id, synced: true }

      await withClaims(admin.id, (tx) => steps.insert(tx, id))
      let events = await eventsFor(id)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ ...common, action: 'insert', before: null, after: { id } })

      await withClaims(admin.id, (tx) => steps.update(tx, id))
      events = await eventsFor(id)
      expect(events).toHaveLength(2)
      expect(events[1]).toMatchObject({ ...common, action: 'update', after: steps.changed })
      expect(events[1]!.before).not.toMatchObject(steps.changed)

      await withClaims(admin.id, (tx) => steps.remove(tx, id))
      events = await eventsFor(id)
      expect(events).toHaveLength(3)
      expect(events[2]).toMatchObject({
        ...common,
        action: 'delete',
        before: steps.changed,
        after: null,
      })
    }
  })

  it('leaves the actor empty when nobody is signed in', async () => {
    const id = await addDepartment()
    expect((await eventsFor(id))[0]!.actor_id).toBeNull()
  })

  it('records invitations without the token hash', async () => {
    const id = randomUUID()
    await sql`insert into invitations (id, org_id, email, role, token_hash, expires_at)
      values (${id}, ${orgId}, 'a@example.com', 'member', ${randomUUID()}, now())`
    await sql`update invitations set revoked_at = now() where id = ${id}`
    const events = await eventsFor(id)
    expect(events).toHaveLength(2)
    for (const event of events) {
      expect(event.after).toMatchObject({ email: 'a@example.com' })
      expect(event.after).not.toHaveProperty('token_hash')
    }
    expect(events[1]!.before).not.toHaveProperty('token_hash')
  })

  it('cannot be changed or deleted, except for the synced flag', async () => {
    const [event] = await eventsFor(await addDepartment())
    const id = event!.id
    const refused = { code: '42501' }
    await expect(
      sql`update audit_events set before = '{}' where id = ${id}`,
    ).rejects.toMatchObject(refused)
    await expect(sql`update audit_events set after = '{}' where id = ${id}`).rejects.toMatchObject(
      refused,
    )
    await expect(
      sql`update audit_events set actor_id = ${admin.id}, synced = false where id = ${id}`,
    ).rejects.toMatchObject(refused)
    await expect(
      sql`update audit_events set updated_at = now(), synced = false where id = ${id}`,
    ).rejects.toMatchObject(refused)
    await expect(sql`delete from audit_events where id = ${id}`).rejects.toMatchObject(refused)
    // Rolled back in any case, so a missing guard cannot empty the shared table.
    await expect(
      sql.begin(async (tx) => {
        await tx`truncate audit_events`
        throw new Error('truncate was allowed')
      }),
    ).rejects.toMatchObject(refused)
    await sql`update audit_events set synced = false where id = ${id}`
  })
})

describe('the company lock', () => {
  it.each(['repeatable read', 'serializable'])('refuses %s', async (level) => {
    const id = await addDepartment()
    await expect(
      sql.begin(`isolation level ${level}`, (tx) => tx`select lock_org(${orgId})`),
    ).rejects.toMatchObject({ code: '25000' })
    await expect(
      sql.begin(`isolation level ${level}`, (tx) => addDepartment(id, orgId, tx)),
    ).rejects.toMatchObject({ code: '25000' })
  })
})

describe('new tables', () => {
  const tables = [
    ...['orgs', 'profiles', 'memberships', 'departments', 'department_members'],
    ...['department_closure', 'invitations', 'audit_events', 'applied_transactions'],
    ...['write_rejections', 'department_people'],
  ]

  it('cannot be truncated by any API role', async () => {
    const rows = await sql`select t, r from unnest(${tables}::text[]) t,
      unnest(array['anon', 'authenticated', 'service_role']) r
      where has_table_privilege(r, 'public.' || t, 'truncate')`
    expect([...rows]).toEqual([])
  })

  it('have created_at and updated_at when a company owns them', async () => {
    const rows = await sql`select table_name from information_schema.columns
      where table_schema = 'public' and table_name = any(${tables})
        and column_name in ('org_id', 'created_at', 'updated_at')
      group by table_name having bool_or(column_name = 'org_id') and count(*) < 3`
    expect([...rows]).toEqual([])
  })
})

describe('as', () => {
  it('runs as the authenticated role with that user as auth.uid()', async () => {
    const [row] = await as(admin.id, (tx) => tx`select current_user as role, auth.uid() as uid`)
    expect(row).toEqual({ role: 'authenticated', uid: admin.id })
  })
})

describe('time zones', () => {
  const set = (id: string, zone: string) =>
    sql`update profiles set timezone = ${zone} where id = ${id}`

  it('are full names only, whatever the list holds', async () => {
    const { id } = await createUser(uniqueEmail())
    for (const zone of ['Mars/Base', 'asia/karachi', 'EST5', 'posix/Asia/Karachi', 'Factory', '']) {
      await expect(set(id, zone), zone).rejects.toMatchObject({ code: 'P0001', message: 'invalid' })
    }
    await set(id, 'Asia/Karachi')
  })

  it('learn a zone that Postgres gained later', async () => {
    const { id } = await createUser(uniqueEmail())
    const zone = 'Antarctica/Troll'
    await sql`delete from private.timezones where name = ${zone}`
    await set(id, zone)
    expect(await sql`select from private.timezones where name = ${zone}`).toHaveLength(1)
  })

  it('cannot be listed or changed by clients', async () => {
    const [row] = await sql`select
      has_table_privilege('authenticated', 'private.timezones', 'select, insert, update, delete') as a,
      has_table_privilege('anon', 'private.timezones', 'select, insert, update, delete') as b`
    expect(row).toEqual({ a: false, b: false })
  })
})
