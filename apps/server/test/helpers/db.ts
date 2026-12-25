import { randomUUID } from 'node:crypto'
import postgres from 'postgres'

// Defaults are the fixed values every local `supabase start` uses, not secrets.
const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SUPABASE_URL = process.env.TEST_SUPABASE_URL ?? 'http://127.0.0.1:54321'
const SUPABASE_KEY =
  process.env.TEST_SUPABASE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH'

for (const url of [DATABASE_URL, SUPABASE_URL]) {
  if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
    throw new Error('These tests write to the database, so they only run against a local Supabase.')
  }
}

/** Connects as the table owner, which row-level security does not apply to. */
export const sql = postgres(DATABASE_URL, { onnotice: () => {} })

/** Tests share one database and leave their rows behind, so every email must be new. */
export const uniqueEmail = (name = 'user') => `${name}-${randomUUID()}@example.com`

/** Signs up through Supabase Auth. A database trigger creates the profile. */
export async function createUser(
  email: string,
): Promise<{ id: string; email: string; token: string }> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: randomUUID() }),
  })
  if (!res.ok) throw new Error(`signup failed: ${res.status} ${await res.text()}`)
  const body = (await res.json()) as { access_token: string; user: { id: string; email: string } }
  return { id: body.user.id, email: body.user.email, token: body.access_token }
}

/** A new company whose only member is `adminUserId`, an active admin. */
export async function createOrg(
  adminUserId: string,
): Promise<{ orgId: string; membershipId: string }> {
  const orgId = randomUUID()
  const membershipId = randomUUID()
  await sql.begin(async (tx) => {
    await tx`insert into orgs (id, name, slug, timezone, currency)
      values (${orgId}, 'Test company', ${`test-${orgId}`}, 'UTC', 'USD')`
    await tx`insert into memberships (id, org_id, user_id, role)
      values (${membershipId}, ${orgId}, ${adminUserId}, 'admin')`
  })
  return { orgId, membershipId }
}
