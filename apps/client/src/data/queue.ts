import { MAX_TRANSACTION_OPS, type WriteOp, type WriteTransaction } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase, DBAdapter, Transaction } from '@powersync/common'

/** The server takes 1 MiB. */
const MAX_BODY_BYTES = 1024 * 1024
/** Leaves room for what the request adds to the queued rows. */
const MAX_QUEUED_BYTES = 1_000_000

export class TooLargeError extends Error {
  constructor() {
    super('This change is too large to save in one go. Split it into smaller ones.')
  }
}

/**
 * Every local write goes through this. What `fn` writes is saved, uploaded and
 * accepted or refused as a whole. Throws TooLargeError and saves nothing if the
 * server could not take it, so that people hear it while they can still act.
 */
export function writeChanges<T>(
  db: CommonPowerSyncDatabase,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.writeTransaction(async (tx) => {
    const { last } = await tx.get<{ last: number }>('select ifnull(max(id), 0) as last from ps_crud')
    const result = await fn(tx)
    const { ops, bytes } = await tx.get<{ ops: number; bytes: number }>(
      `select count(*) as ops, ifnull(sum(length(cast(data as blob))), 0) as bytes
        from ps_crud where id > ?`,
      [last],
    )
    if (ops > MAX_TRANSACTION_OPS || bytes > MAX_QUEUED_BYTES) throw new TooLargeError()
    return result
  })
}

/** How many saved changes wait to be uploaded. One writeChanges is one. */
export async function pendingChanges(db: CommonPowerSyncDatabase): Promise<number> {
  const { n } = await db.get<{ n: number }>('select count(distinct tx_id) as n from ps_crud')
  return n
}

export type Upload = {
  body: WriteTransaction
  json: string
  /** The server would refuse it with 413, or as a whole for its number of operations. */
  tooLarge: boolean
  /** Takes it off the queue. */
  complete: () => Promise<void>
}

/** The oldest transaction in the queue. It keeps its clientTxId however often it is sent. */
export async function nextUpload(db: CommonPowerSyncDatabase): Promise<Upload | null> {
  const tx = await db.getNextCrudTransaction()
  if (!tx) return null
  const key = String(tx.crud[0]!.clientId) // ps_crud ids are never used again
  const ops = tx.crud.map(
    (entry): WriteOp => ({ op: entry.op, table: entry.table, id: entry.id, data: entry.opData }),
  )
  const body = { clientTxId: await clientTxId(db, key), ops }
  const json = JSON.stringify(body)
  return {
    body,
    json,
    tooLarge:
      ops.length > MAX_TRANSACTION_OPS || new TextEncoder().encode(json).length > MAX_BODY_BYTES,
    async complete() {
      await tx.complete()
      // Only after it left the queue: a new id would make the server apply it again.
      await db.execute('delete from upload_ids where id = ?', [key])
    },
  }
}

function clientTxId(db: CommonPowerSyncDatabase, key: string): Promise<string> {
  return db.writeTransaction(async (tx) => {
    const known = await tx.getOptional<{ client_tx_id: string }>(
      'select client_tx_id from upload_ids where id = ?',
      [key],
    )
    if (known) return known.client_tx_id
    const id = crypto.randomUUID()
    await tx.execute('insert into upload_ids (id, client_tx_id) values (?, ?)', [key, id])
    return id
  })
}

export type UnsentReason = 'invalid' | 'too_large'

/**
 * Takes a transaction that can never be uploaded off the queue, so that later ones
 * can go, and keeps it in unsent_changes for its author to see.
 */
export async function setAside(db: CommonPowerSyncDatabase, upload: Upload, reason: UnsentReason) {
  const { clientTxId: id } = upload.body
  await db.writeTransaction(async (tx) => {
    // The app may have closed between the two steps last time.
    if (await tx.getOptional('select id from unsent_changes where id = ?', [id])) return
    await tx.execute(
      'insert into unsent_changes (id, reason, payload, created_at) values (?, ?, ?, ?)',
      [id, reason, upload.json, new Date().toISOString()],
    )
  })
  await upload.complete()
}

type QueuedRow = { id: number; tx_id: number; data: string }
type UnsentRow = Record<'id' | 'reason' | 'payload' | 'created_at' | 'dismissed_at', string | null>
export type RescuedQueue = {
  queue: QueuedRow[]
  uploadIds: { id: string; client_tx_id: string }[]
  unsent: UnsentRow[]
}

/** Everything that exists only on this device, or null if it cannot be read. */
export async function rescueQueue(db: { database: DBAdapter }): Promise<RescuedQueue | null> {
  // Not through db itself, which waits for a start that may have failed.
  const { database } = db
  try {
    return {
      queue: await database.getAll<QueuedRow>('select id, tx_id, data from ps_crud order by id'),
      uploadIds: await database.getAll(
        "select id, data ->> 'client_tx_id' as client_tx_id from ps_data_local__upload_ids",
      ),
      unsent: await database.getAll(
        `select id, data ->> 'reason' as reason, data ->> 'payload' as payload,
          data ->> 'created_at' as created_at, data ->> 'dismissed_at' as dismissed_at
        from ps_data_local__unsent_changes`,
      ),
    }
  } catch {
    return null
  }
}

/** Puts a rescued queue in an empty database: the same transactions in the same order. */
export async function restoreQueue(db: CommonPowerSyncDatabase, rescued: RescuedQueue) {
  const transactions = new Map<number, QueuedRow[]>()
  for (const row of rescued.queue) {
    transactions.set(row.tx_id, [...(transactions.get(row.tx_id) ?? []), row])
  }
  for (const rows of transactions.values()) {
    await db.writeTransaction(async (tx) => {
      for (const row of rows) {
        const { op, id, type, data } = JSON.parse(row.data)
        await tx.execute('insert into powersync_crud (op, id, type, data) values (?, ?, ?, ?)', [
          op,
          id,
          type,
          data ? JSON.stringify(data) : null,
        ])
      }
      const known = rescued.uploadIds.find(({ id }) => id === String(rows[0]!.id))
      if (!known) return
      // Its first row has a new ps_crud id.
      const { last } = await tx.get<{ last: number }>('select max(id) as last from ps_crud')
      await tx.execute('insert into upload_ids (id, client_tx_id) values (?, ?)', [
        String(last - rows.length + 1),
        known.client_tx_id,
      ])
    })
  }
  for (const { id, reason, payload, created_at, dismissed_at } of rescued.unsent) {
    await db.execute(
      `insert into unsent_changes (id, reason, payload, created_at, dismissed_at)
        values (?, ?, ?, ?, ?)`,
      [id, reason, payload, created_at, dismissed_at],
    )
  }
}
