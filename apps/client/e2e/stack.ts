import { randomUUID } from 'node:crypto'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import postgres from 'postgres'

/** The test stack in infra/test-stack. Not configurable, because the main stack holds real data. */
export const STACK = {
  databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
  supabaseUrl: 'http://127.0.0.1:55321',
  powerSyncUrl: 'http://127.0.0.1:55328',
  smtpUrl: 'smtp://127.0.0.1:55325',
  publishableKey: 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH',
  // The same on every local Supabase, so no secret. For the server only.
  secretKey: 'sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz',
}
export const API_PORT = 55387
export const PAGE_URL = 'http://localhost:55373'
/**
 * The app itself, with an API of its own, which allows one web origin. On 127.0.0.1 because
 * that is the host of the stack's `site_url`: Supabase Auth sends links back to no other.
 */
export const APP_API_PORT = 55388
export const APP_URL = 'http://127.0.0.1:55374'
export const MAIL_URL = 'http://127.0.0.1:55324'

export const sql = postgres(STACK.databaseUrl, { onnotice: () => {} })

export type Person = { id: string; email: string; password: string; orgId: string }

/** For cleaning up after a test. */
export const createdIds: string[] = []

async function createAccount() {
  const email = `client-${randomUUID()}@example.com`
  const password = randomUUID()
  const res = await fetch(`${STACK.supabaseUrl}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: STACK.publishableKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) throw new Error(`signup failed: ${res.status} ${await res.text()}`)
  const { user } = (await res.json()) as { user: { id: string } }
  createdIds.push(user.id)
  return { id: user.id, email, password }
}

/** A new account that is the admin of a new company called `company`. */
export async function createAdmin(company: string): Promise<Person> {
  const user = await createAccount()
  const orgId = randomUUID()
  await sql.begin(async (tx) => {
    await tx`insert into orgs (id, name, slug, timezone, currency)
      values (${orgId}, ${company}, ${`test-${orgId}`}, 'UTC', 'USD')`
    await tx`insert into memberships (id, org_id, user_id, role)
      values (${randomUUID()}, ${orgId}, ${user.id}, 'admin')`
  })
  return { ...user, orgId }
}

/** A new account in an existing company. */
export async function createMember(orgId: string): Promise<Person> {
  const user = await createAccount()
  await sql`insert into memberships (id, org_id, user_id, role) values (${randomUUID()}, ${orgId}, ${user.id}, 'member')`
  return { ...user, orgId }
}

/** Colleagues who never sign in. Returns the ids of their memberships. */
export async function addPeople(orgId: string, people: { name: string; title?: string; role?: string }[]) {
  const rows = people.map(({ name, title = null, role = 'member' }) => ({
    user: randomUUID(),
    id: randomUUID(),
    email: `client-${randomUUID()}@example.com`,
    name,
    title,
    role,
  }))
  await sql.begin(async (tx) => {
    await tx`insert into auth.users ${tx(rows.map(({ user, email }) => ({ id: user, email })))}`
    await tx`update profiles p set full_name = r.name
      from jsonb_to_recordset(${tx.json(rows)}) as r("user" uuid, name text) where p.id = r."user"`
    await tx`insert into memberships ${tx(
      rows.map(({ user, id, title, role }) => ({ id, org_id: orgId, user_id: user, title, role })),
    )}`
  })
  return rows.map(({ id }) => id)
}

/** A cable between the page and one server that can be pulled out, also for its workers. On any free port by default. */
export async function cable(target: string, ownPort = 0) {
  const { hostname, port } = new URL(target)
  const sockets = new Set<Socket>()
  let plugged = true
  const server = createServer((client) => {
    if (!plugged) return client.destroy()
    const upstream = connect(Number(port), hostname)
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      sockets.add(from)
      from.on('error', () => {})
      from.on('close', () => {
        sockets.delete(from)
        to.destroy()
      })
      from.pipe(to)
    }
  })
  await new Promise<void>((resolve) => server.listen(ownPort, '127.0.0.1', resolve))
  const unplug = () => {
    plugged = false
    for (const socket of sockets) socket.destroy()
  }
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    unplug,
    plug: () => void (plugged = true),
    close() {
      unplug()
      server.close()
    },
  }
}

/** The three servers as one device sees them. */
export async function network() {
  const [auth, api, sync] = await Promise.all([
    cable(STACK.supabaseUrl),
    cable(`http://127.0.0.1:${API_PORT}`),
    cable(STACK.powerSyncUrl),
  ])
  const all = [auth, api, sync]
  return {
    config: {
      supabaseUrl: auth.url,
      publishableKey: STACK.publishableKey,
      apiUrl: api.url,
      powerSyncUrl: sync.url,
    },
    unplug: () => all.forEach((one) => one.unplug()),
    plug: () => all.forEach((one) => one.plug()),
    close: () => all.forEach((one) => one.close()),
  }
}
