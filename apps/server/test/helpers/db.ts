import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { resolveTarget } from './target'

const { databaseUrl, supabaseUrl } = resolveTarget(process.env)
export { databaseUrl, supabaseUrl }
/** The test stack's mail catcher: where to send, and where to read what arrived. */
export const smtpUrl = 'smtp://127.0.0.1:55325'
export const mailUrl = 'http://127.0.0.1:55324'
// The publishable key every local `supabase start` uses, not a secret.
const SUPABASE_KEY =
  process.env.TEST_SUPABASE_KEY ?? 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH'
// The secret key every local `supabase start` uses. It opens nothing but such a stack.
export const secretKey =
  process.env.TEST_SUPABASE_SECRET_KEY ?? 'sb_secret_N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz'

/** Connects as the table owner, which row-level security does not apply to. */
export const sql = postgres(databaseUrl, { onnotice: () => {} })

/** Tests share one database and leave their rows behind, so every email must be new. */
export const uniqueEmail = (name = 'user') => `${name}-${randomUUID()}@example.com`

/** Signs up through Supabase Auth. A database trigger creates the profile. */
export async function createUser(
  email: string,
  metadata: Record<string, unknown> = {},
): Promise<{ id: string; email: string; token: string }> {
  const res = await fetch(`${supabaseUrl}/auth/v1/signup`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: randomUUID(), data: metadata }),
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
