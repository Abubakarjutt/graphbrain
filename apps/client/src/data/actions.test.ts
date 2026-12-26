import type { Role } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase } from '@powersync/common'
import { beforeEach, describe, expect, it } from 'vitest'
import { device } from '../../test/db'
import {
  addToDepartment,
  archiveDepartment,
  createDepartment,
  dismissRefusal,
  moveDepartment,
  removeFromDepartment,
  renameDepartment,
  setLead,
  setManager,
  setTitle,
  updateCompany,
  updateProfile,
  type Actor,
  type Outcome,
} from './actions'
import { nextUpload } from './queue'

let db: CommonPowerSyncDatabase
let actor: Actor

beforeEach(async () => {
  db = (await device()).open()
  await db.init()
  actor = { db, userId: 'ann', orgId: 'o1' }
  await db.writeTransaction(async (tx) => {
    await tx.execute("insert into profiles (id, full_name, timezone) values ('ann', 'Ann Lee', 'Japan')")
    // d1 > d2 > d3 > d4 > d5 > d6, and "side" beside them.
    for (const n of [1, 2, 3, 4, 5, 6]) {
      await tx.execute('insert into departments (id, org_id, name, parent_id) values (?, ?, ?, ?)', [
        `d${n}`, 'o1', `Level ${n}`, n === 1 ? null : `d${n - 1}`,
      ])
    }
    await tx.execute("insert into departments (id, org_id, name) values ('side', 'o1', 'Side'), ('far', 'o2', 'Far')")
    await tx.execute("insert into departments (id, org_id, name, archived_at) values ('old', 'o1', 'Old', '2026-01-01T00:00:00Z')")
    for (const [id, org, status, manager] of [
      ['boss', 'o1', 'active', null],
      ['bob', 'o1', 'active', 'boss'],
      ['cat', 'o1', 'active', 'bob'],
      ['gone', 'o1', 'deactivated', null],
      ['away', 'o2', 'active', null],
    ]) {
      await tx.execute(
        "insert into memberships (id, org_id, user_id, role, status, manager_membership_id, title) values (?, ?, ?, 'member', ?, ?, 'Old title')",
        [id, org, `u-${id}`, status, manager],
      )
    }
    await tx.execute("insert into memberships (id, org_id, user_id, role, status) values ('me', 'o1', 'ann', 'hr', 'active')")
    await tx.execute("insert into department_members (id, org_id, department_id, membership_id) values ('l1', 'o1', 'side', 'bob')")
    await tx.execute('delete from ps_crud')
  })
})

const as = (role: Role) => db.execute("update memberships set role = ? where id = 'me'", [role]).then(() => db.execute('delete from ps_crud'))
const ops = async () => (await nextUpload(db))?.body.ops ?? []
const saved = (outcome: Outcome) => {
  if (!outcome.ok) throw new Error(outcome.message)
  return outcome
}
async function refused(outcome: Promise<Outcome>, message: RegExp) {
  expect(await outcome).toMatchObject({ ok: false, message: expect.stringMatching(message) })
  expect(await ops()).toEqual([])
}

describe('what each action writes and queues, without a connection', () => {
  it('createDepartment', async () => {
    const { id } = saved(await createDepartment(actor, { name: ' Research ', parentId: 'd1' }))
    expect(await db.get('select org_id, name, parent_id from departments where id = ?', [id])).toEqual({
      org_id: 'o1', name: 'Research', parent_id: 'd1',
    })
    expect(await ops()).toEqual([
      { op: 'PUT', table: 'departments', id, data: { org_id: 'o1', name: 'Research', parent_id: 'd1' } },
    ])
  })

  it.each<[string, () => Promise<Outcome>, object]>([
    ['renameDepartment', () => renameDepartment(actor, { id: 'd1', name: ' Ops ' }), { op: 'PATCH', table: 'departments', id: 'd1', data: { name: 'Ops' } }],
    ['moveDepartment', () => moveDepartment(actor, { id: 'd2', parentId: 'side' }), { op: 'PATCH', table: 'departments', id: 'd2', data: { parent_id: 'side' } }],
    ['moveDepartment to the top', () => moveDepartment(actor, { id: 'd2', parentId: null }), { op: 'PATCH', table: 'departments', id: 'd2', data: { parent_id: null } }],
    ['setLead', () => setLead(actor, { id: 'd1', membershipId: 'bob' }), { op: 'PATCH', table: 'departments', id: 'd1', data: { lead_membership_id: 'bob' } }],
    ['archiveDepartment', () => archiveDepartment(actor, { id: 'd6' }), { op: 'PATCH', table: 'departments', id: 'd6', data: { archived_at: expect.stringMatching(/^\d{4}-.*Z$/) } }],
    ['addToDepartment', () => addToDepartment(actor, { departmentId: 'd1', membershipId: 'bob' }), { op: 'PUT', table: 'department_members', id: expect.any(String), data: { org_id: 'o1', department_id: 'd1', membership_id: 'bob' } }],
    ['setManager', () => setManager(actor, { membershipId: 'cat', managerId: 'boss' }), { op: 'PATCH', table: 'memberships', id: 'cat', data: { manager_membership_id: 'boss' } }],
    ['setManager to no one', () => setManager(actor, { membershipId: 'cat', managerId: null }), { op: 'PATCH', table: 'memberships', id: 'cat', data: { manager_membership_id: null } }],
    ['setTitle', () => setTitle(actor, { membershipId: 'bob', title: ' Lead ' }), { op: 'PATCH', table: 'memberships', id: 'bob', data: { title: 'Lead' } }],
    ['setTitle to none', () => setTitle(actor, { membershipId: 'bob', title: ' ' }), { op: 'PATCH', table: 'memberships', id: 'bob', data: { title: null } }],
    ['updateProfile', () => updateProfile(actor, { fullName: 'Ann Low', timezone: 'Asia/Karachi', avatarPath: 'ann/1.jpg' }), { op: 'PATCH', table: 'profiles', id: 'ann', data: { full_name: 'Ann Low', timezone: 'Asia/Karachi', avatar_path: 'ann/1.jpg' } }],
  ])('%s', async (_, run, op) => {
    expect(saved(await run()).changed).toBe(true)
    expect(await ops()).toEqual([op])
  })

  it('removeFromDepartment, and the queue still knows who it was', async () => {
    saved(await removeFromDepartment(actor, { departmentId: 'side', membershipId: 'bob' }))
    expect(await db.getAll('select id from department_members')).toEqual([])
    expect(await ops()).toMatchObject([{ op: 'DELETE', table: 'department_members', id: 'l1' }])
    const { data } = await db.get<{ data: string }>('select data from ps_crud')
    expect(JSON.parse(data).old).toMatchObject({ department_id: 'side', membership_id: 'bob' })
  })
})

it('writes nothing when nothing is different', async () => {
  for (const outcome of [
    await renameDepartment(actor, { id: 'd1', name: 'Level 1 ' }),
    await moveDepartment(actor, { id: 'd2', parentId: 'd1' }),
    await addToDepartment(actor, { departmentId: 'side', membershipId: 'bob' }),
    await removeFromDepartment(actor, { departmentId: 'd1', membershipId: 'bob' }),
    await setManager(actor, { membershipId: 'bob', managerId: 'boss' }),
    await setTitle(actor, { membershipId: 'bob', title: 'Old title' }),
    await updateProfile(actor, { fullName: 'Ann Lee', timezone: 'Japan' }), // a zone the list does not have
  ]) {
    expect(outcome).toMatchObject({ ok: true, changed: false })
  }
  expect(await ops()).toEqual([])
})

describe('invalid input writes nothing and says why', () => {
  const name = 'x'.repeat(121)
  it.each<[string, () => Promise<Outcome>, RegExp]>([
    ['a blank name', () => createDepartment(actor, { name: '  ', parentId: null }), /Enter a name/],
    ['a long name', () => renameDepartment(actor, { id: 'd1', name }), /120 characters/],
    ['a 7th level', () => createDepartment(actor, { name: 'Deep', parentId: 'd6' }), /6 levels/],
    ['a subtree that gets too deep', () => moveDepartment(actor, { id: 'd1', parentId: 'side' }), /6 levels/],
    ['a parent below it', () => moveDepartment(actor, { id: 'd1', parentId: 'd3' }), /inside itself/],
    ['itself as parent', () => moveDepartment(actor, { id: 'd1', parentId: 'd1' }), /inside itself/],
    ['an archived parent', () => moveDepartment(actor, { id: 'side', parentId: 'old' }), /archived/],
    ['a department of another company', () => renameDepartment(actor, { id: 'far', name: 'Mine' }), /no longer exists/],
    ['a parent of another company', () => moveDepartment(actor, { id: 'side', parentId: 'far' }), /no longer exists/],
    ['archiving with departments inside', () => archiveDepartment(actor, { id: 'd1' }), /inside it first/],
    ['an archived department', () => addToDepartment(actor, { departmentId: 'old', membershipId: 'bob' }), /archived/],
    ['a person of another company', () => addToDepartment(actor, { departmentId: 'side', membershipId: 'away' }), /no longer in/],
    ['somebody who has left', () => addToDepartment(actor, { departmentId: 'side', membershipId: 'gone' }), /deactivated/],
    ['themselves as manager', () => setManager(actor, { membershipId: 'bob', managerId: 'bob' }), /report to themselves/],
    ['a manager who reports to them', () => setManager(actor, { membershipId: 'boss', managerId: 'cat' }), /report to themselves/],
    ['a manager who has left', () => setManager(actor, { membershipId: 'bob', managerId: 'gone' }), /deactivated/],
    ['a lead of another company', () => setLead(actor, { id: 'd1', membershipId: 'away' }), /no longer in/],
    ['a long title', () => setTitle(actor, { membershipId: 'bob', title: name }), /120 characters/],
    ['a blank own name', () => updateProfile(actor, { fullName: '', timezone: 'Asia/Karachi' }), /Enter a name/],
    ['an unknown time zone', () => updateProfile(actor, { timezone: 'Mars/Olympus' }), /time zone/],
    ["somebody else's photo", () => updateProfile(actor, { avatarPath: 'bob/1.jpg' }), /photo/],
  ])('%s', (_, run, message) => refused(run(), message))
})

describe('a role that may not', () => {
  it.each(['finance', 'member', 'guest'] as const)('%s edits only their own profile', async (role) => {
    await as(role)
    const no = /not allowed/
    await refused(createDepartment(actor, { name: 'New', parentId: null }), no)
    await refused(renameDepartment(actor, { id: 'd1', name: 'New' }), no)
    await refused(moveDepartment(actor, { id: 'd2', parentId: null }), no)
    await refused(setLead(actor, { id: 'd1', membershipId: null }), no)
    await refused(archiveDepartment(actor, { id: 'd6' }), no)
    await refused(addToDepartment(actor, { departmentId: 'd1', membershipId: 'bob' }), no)
    await refused(removeFromDepartment(actor, { departmentId: 'side', membershipId: 'bob' }), no)
    await refused(setManager(actor, { membershipId: 'bob', managerId: null }), no)
    await refused(setTitle(actor, { membershipId: 'bob', title: 'New' }), no)
    saved(await updateProfile(actor, { fullName: 'Ann Low' }))
  })

  it('nobody without an active membership', async () => {
    await refused(createDepartment({ ...actor, orgId: 'o2' }, { name: 'New', parentId: null }), /not allowed/)
  })
})

describe('updateCompany', () => {
  beforeEach(async () => {
    await db.execute("insert into orgs (id, name, timezone, currency) values ('o1', 'Acme', 'Japan', 'USD')")
    await as('admin')
  })

  it('writes only what is different, for admins', async () => {
    saved(await updateCompany(actor, { name: ' Acme Ltd ', timezone: 'Japan', currency: 'USD' }))
    expect(await ops()).toEqual([{ op: 'PATCH', table: 'orgs', id: 'o1', data: { name: 'Acme Ltd' } }])
  })

  it('refuses what is not valid, and everybody else', async () => {
    await refused(updateCompany(actor, { name: ' ' }), /Enter a name/)
    await refused(updateCompany(actor, { timezone: 'Mars/Olympus' }), /time zone/)
    await refused(updateCompany(actor, { currency: 'usd' }), /currency/)
    for (const role of ['hr', 'finance', 'member', 'guest'] as const) {
      await as(role)
      await refused(updateCompany(actor, { name: 'New' }), /not allowed/)
    }
  })
})

it('dismisses a refused change', async () => {
  await db.execute("insert into write_rejections (id, message) values ('r1', 'No'), ('r2', 'No')")
  await db.execute('delete from ps_crud')
  await dismissRefusal(db, 'r1')
  expect(await db.getAll('select id from write_rejections where dismissed_at is null')).toEqual([{ id: 'r2' }])
  expect(await ops()).toMatchObject([{ op: 'PATCH', table: 'write_rejections', id: 'r1' }])
})
