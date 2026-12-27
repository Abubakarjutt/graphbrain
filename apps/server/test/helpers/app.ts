import { randomUUID } from 'node:crypto'
import type { Role } from '@graphbrain/domain'
import { createApp, type AppDeps } from '../../src/app'
import { createTokenVerifier } from '../../src/auth'
import type { Mail } from '../../src/mail'
import { createUser, sql, supabaseUrl, uniqueEmail } from './db'

export const APP_URL = 'https://app.example.com'
export const DESKTOP_ORIGIN = 'app://graphbrain'

/** The link in an invitation mail. */
export const linkIn = (mail: Mail) => /https:\/\/\S+/.exec(mail.text)![0]

/** The app on the test database, with mail kept in `sent`, removed files in `removed` and a clock tests can set. */
export function testApp(overrides: Partial<AppDeps> = {}) {
  const sent: Mail[] = []
  const removed: string[] = []
  const clock = { now: new Date() }
  const app = createApp({
    sql,
    verifyToken: createTokenVerifier(supabaseUrl),
    sendMail: async (mail) => void sent.push(mail),
    removeFiles: async (paths) => void removed.push(...paths),
    now: () => clock.now,
    appUrl: APP_URL,
    desktopOrigin: DESKTOP_ORIGIN,
    ...overrides,
  })

  /** Sends a request, signed in when `token` is given. `body` is the parsed JSON, or null. */
  async function call(
    method: string,
    path: string,
    token?: string | null,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await app.request(path, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null }
  }

  return { app, call, sent, removed, clock }
}

export type Person = Awaited<ReturnType<typeof createUser>> & { membershipId: string }

export async function addMember(orgId: string, role: Role, status = 'active'): Promise<Person> {
  const user = await createUser(uniqueEmail(role))
  const membershipId = randomUUID()
  await sql`insert into memberships (id, org_id, user_id, role, status)
    values (${membershipId}, ${orgId}, ${user.id}, ${role}, ${status})`
  return { ...user, membershipId }
}

export async function addDepartment(orgId: string) {
  const id = randomUUID()
  await sql`insert into departments (id, org_id, name) values (${id}, ${orgId}, 'Design')`
  return id
}

export async function membership(id: string) {
  const [row] = await sql`select role, status from memberships where id = ${id}`
  return row && { role: row.role as Role, status: row.status as string }
}

/**
 * Holds the company lock until `count` requests started by `run` wait for it, so
 * that they truly overlap, then lets them go.
 */
export async function overlap<T>(orgId: string, count: number, run: () => Promise<T>): Promise<T> {
  const holder = await sql.reserve()
  try {
    await holder`begin`
    const [row] = await holder`select lock_org(${orgId}), pg_backend_pid() as pid`
    const results = run()
    for (;;) {
      const waiting = await sql`select from pg_stat_activity where ${row!.pid} = any (pg_blocking_pids(pid))`
      if (waiting.length >= count) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await holder`commit`
    return await results
  } finally {
    await holder`rollback`
    holder.release()
  }
}
