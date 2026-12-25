import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { CLIENT_SCHEMA, type WriteOp } from '@graphbrain/domain'
import { column, PowerSyncDatabase, Schema, Table, type MutationUploader } from '@powersync/node'
import { testApp } from './app'
import { databaseUrl } from './db'
import { TEST_POWERSYNC } from './target'

const { text } = column

// What a test writes with execute(). rows() does not depend on it.
const schema = new Schema({
  orgs: new Table({ name: text, slug: text, timezone: text, currency: text }),
  profiles: new Table({ email: text, full_name: text, avatar_path: text, timezone: text }),
  memberships: new Table({
    ...{ org_id: text, user_id: text, role: text, status: text, title: text },
    ...{ manager_membership_id: text, full_name: text, email: text },
  }),
  departments: new Table({
    ...{ org_id: text, name: text, parent_id: text, lead_membership_id: text, archived_at: text },
  }),
  department_members: new Table({ org_id: text, department_id: text, membership_id: text }),
  invitations: new Table({ org_id: text, email: text, role: text, department_id: text }),
  audit_events: new Table({ org_id: text, action: text, entity: text, entity_id: text }),
  write_rejections: new Table({ user_id: text, org_id: text, reason_code: text, dismissed_at: text }),
  // Never synced. Declared so that rows() can prove it.
  department_closure: new Table({ org_id: text }),
  applied_transactions: new Table({ user_id: text }),
  department_people: new Table({ org_id: text }),
})

const WAIT_MS = 30_000

type Row = Record<string, unknown> & { id: string }

/** A device of that user: a real PowerSync client on the test stack, with its own database file. */
export async function syncAs(
  user: { id: string; token: string },
  /** Connection parameters, which any client can make up. */
  params: Record<string, string> = {},
) {
  if (new URL(databaseUrl).port !== '55322') {
    throw new Error('PowerSync only serves the test stack.')
  }
  const directory = await mkdtemp(join(tmpdir(), 'graphbrain-sync-'))
  const db = new PowerSyncDatabase({
    schema,
    // A new name each time: the SDK lets only one database of a name in a process connect.
    database: { dbFilename: `${randomUUID()}.db`, dbLocation: directory, readWorkerCount: 1 },
  })

  const { call } = testApp()
  const txIds = new Map<number | undefined, string>() // the same id when an upload is retried
  const upload: MutationUploader = async ({ database }) => {
    const tx = await database.getNextCrudTransaction()
    if (!tx) return
    if (!txIds.has(tx.transactionId)) txIds.set(tx.transactionId, randomUUID())
    const ops = tx.crud.map(
      (entry): WriteOp => ({ op: entry.op, table: entry.table, id: entry.id, data: entry.opData }),
    )
    const body = { clientTxId: txIds.get(tx.transactionId), ops }
    const headers = { 'x-client-schema': String(CLIENT_SCHEMA) }
    const res = await call('POST', '/sync/transactions', user.token, body, headers)
    if (res.status !== 200) throw new Error(`upload: ${res.status} ${JSON.stringify(res.body)}`)
    await tx.complete()
  }

  const goOnline = () =>
    db.connect({
      powerSyncEndpoint: TEST_POWERSYNC.url,
      authenticator: { resolveCredentials: async () => user.token },
      upload,
      params,
      checkpointMode: 'requests',
      retryDelayMs: 500,
    })
  await goOnline()
  const subscriptions: unknown[] = [] // the SDK warns about ones nobody holds

  return {
    /** Every column the service sent, whatever the schema above says, plus local changes. */
    async rows(table: string): Promise<Row[]> {
      const rows = await db.getAll<{ id: string; data: string }>(
        `select id, data from "ps_data__${table}" order by id`,
      )
      return rows.map(({ id, data }) => ({ ...JSON.parse(data), id }))
    },
    /** Everything the service sent, as stored, also for tables the schema above lacks. */
    async received(): Promise<{ table: string; id: string; data: string }[]> {
      return db.getAll(
        'select row_type as "table", row_id as id, data from ps_oplog where data is not null',
      )
    },
    execute: (sql: string, params?: unknown[]) => db.execute(sql, params as never[]),
    /** Resolves when everything committed in Postgres before this call is on the device. */
    async waitForSync() {
      const signal = AbortSignal.timeout(WAIT_MS)
      const request = await db.requestCheckpoint()
      await request.waitForSync({ signal })
    },
    /** Asks for a stream, with parameters that any client can make up. */
    async subscribe(stream: string, parameters: Record<string, string>) {
      subscriptions.push(await db.syncStream(stream, parameters).subscribe())
    },
    goOffline: () => db.disconnect(),
    goOnline,
    async close() {
      await db.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

export type Device = Awaited<ReturnType<typeof syncAs>>

/**
 * What the service itself logged for that user's checkpoints since `since`: how
 * many buckets, and how many parameter query results, both limited to 1,000.
 */
export async function checkpointCounts(userId: string, since: Date) {
  const { stdout, stderr } = await promisify(execFile)(
    'docker',
    ['logs', '--since', since.toISOString(), TEST_POWERSYNC.container],
    { maxBuffer: 64 * 1024 * 1024 },
  )
  return `${stdout}\n${stderr}`
    .split('\n')
    .filter((line) => line.startsWith('{') && line.includes(userId))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.user_id === userId && typeof entry.buckets === 'number')
    .map((entry) => ({
      buckets: entry.buckets as number,
      parameterResults: entry.parameter_query_results as number,
    }))
}
