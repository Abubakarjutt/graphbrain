import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { addDepartment, addMember, type Person } from './helpers/app'
import { createOrg, createUser, sql, supabaseUrl, uniqueEmail } from './helpers/db'

// Through Supabase Storage itself, as the app does it.

type User = { id: string; token: string }
let orgId: string
let ann: User
let bob: Person
let guest: Person
let stranger: User // admin of another company

beforeAll(async () => {
  ann = await createUser(uniqueEmail('ann'))
  ;({ orgId } = await createOrg(ann.id))
  bob = await addMember(orgId, 'member')
  guest = await addMember(orgId, 'guest')
  stranger = await createUser(uniqueEmail('stranger'))
  await createOrg(stranger.id)
})
afterAll(() => sql.end())

const storage = (method: string, path: string, user: User | null, body: RequestInit['body'] | null = null, type = 'image/jpeg') =>
  fetch(`${supabaseUrl}/storage/v1/object/${path}`, {
    method,
    headers: { 'content-type': type, ...(user ? { authorization: `Bearer ${user.token}` } : {}) },
    body,
  })
const upload = (user: User | null, name: string, type?: string, body: RequestInit['body'] = 'photo') =>
  storage('POST', `avatars/${name}`, user, body, type)
const newName = (owner: User) => `${owner.id}/${randomUUID()}.jpg`
const stored = async (name: string) =>
  (await sql`select from storage.objects where bucket_id = 'avatars' and name = ${name}`).length === 1
const usePhoto = (user: User, name: string | null) =>
  sql`update profiles set avatar_path = ${name} where id = ${user.id}`

const sees = async (user: User | null, name: string) =>
  (await storage('GET', `authenticated/avatars/${name}`, user)).ok

it('takes a photo into the folder of the person who sends it', async () => {
  const name = newName(ann)
  expect((await upload(ann, name)).status).toBe(200)
  expect(await stored(name)).toBe(true)
})

it("refuses another person's folder, no folder, and nobody", async () => {
  const names = [newName(bob), `${randomUUID()}.jpg`, `x/${newName(ann)}`]
  for (const name of names) {
    expect((await upload(ann, name)).ok, name).toBe(false)
    expect(await stored(name)).toBe(false)
  }
  const mine = newName(ann)
  expect((await upload(null, mine)).ok).toBe(false)
  expect(await stored(mine)).toBe(false)
})

it('refuses other types and files over 1 MB', async () => {
  for (const [type, body] of [
    ['image/svg+xml', '<svg/>'],
    ['text/html', '<p>'],
    ['image/jpeg', new Uint8Array(1024 * 1024 + 1)],
  ] as const) {
    const name = newName(ann)
    expect((await upload(ann, name, type, body)).ok, type).toBe(false)
    expect(await stored(name)).toBe(false)
  }
})

it('never replaces a file, not even your own', async () => {
  const name = newName(ann)
  await upload(ann, name)
  const again = await fetch(`${supabaseUrl}/storage/v1/object/avatars/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'image/jpeg', authorization: `Bearer ${ann.token}`, 'x-upsert': 'true' },
    body: 'other',
  })
  expect(again.ok).toBe(false)
})

it('shows the photo in use to colleagues, and to no other company', async () => {
  const [old, now] = [newName(ann), newName(ann)]
  await upload(ann, old)
  await upload(ann, now)
  await usePhoto(ann, now)
  expect(await sees(ann, old)).toBe(true)
  expect(await sees(bob, now)).toBe(true)
  expect(await sees(bob, old)).toBe(false)
  expect(await sees(stranger, now)).toBe(false)
  expect(await sees(null, now)).toBe(false)
  // Naming it as your own photo does not open it.
  await usePhoto(stranger, old)
  expect(await sees(stranger, old)).toBe(false)
})

it('shows it to a guest who shares a department, and not to who has left', async () => {
  const name = newName(bob)
  await upload(bob, name)
  await usePhoto(bob, name)
  expect(await sees(guest, name)).toBe(false)
  const department = await addDepartment(orgId)
  for (const { membershipId } of [bob, guest]) {
    await sql`insert into department_members (id, org_id, department_id, membership_id)
      values (${randomUUID()}, ${orgId}, ${department}, ${membershipId})`
  }
  expect(await sees(guest, name)).toBe(true)
  await sql`update memberships set status = 'deactivated' where id = ${guest.membershipId}`
  expect(await sees(guest, name)).toBe(false)
})

it("deletes your own photo when it is no longer used, and nobody else's", async () => {
  const name = newName(bob)
  await upload(bob, name)
  await usePhoto(bob, name)
  await storage('DELETE', `avatars/${name}`, bob)
  expect(await stored(name)).toBe(true)
  await usePhoto(bob, null)
  await storage('DELETE', `avatars/${name}`, ann)
  expect(await stored(name)).toBe(true)
  expect((await storage('DELETE', `avatars/${name}`, bob)).ok).toBe(true)
  expect(await stored(name)).toBe(false)
})

it('keeps the photo that a former company still shows', async () => {
  const cat = await addMember(orgId, 'member')
  await createOrg(cat.id)
  const [old, now] = [newName(cat), newName(cat)]
  await upload(cat, old)
  await upload(cat, now)
  await usePhoto(cat, old)
  await sql`update memberships set status = 'deactivated' where id = ${cat.membershipId}`
  await usePhoto(cat, now)
  expect((await storage('DELETE', `avatars/${old}`, cat)).ok).toBe(false)
  expect(await sees(ann, old)).toBe(true)
})
