import { MAX_TRANSACTION_OPS, type WriteOp, type WriteTransaction } from '@graphbrain/domain'
import type { CommonPowerSyncDatabase, DBAdapter, Transaction } from '@powersync/common'
import { saveTyped, unsavedTexts } from './unsaved'

/** The server takes 1 MiB. */
const MAX_BODY_BYTES = 1024 * 1024
/** Leaves room for what the request adds to the queued rows. */
const MAX_QUEUED_BYTES = 1_000_000

export class TooLargeError extends Error {
  constructor() {
    super('This change is too large to save in one go. Split it into smaller ones.')
  }
}

/** Another tab signed out, and this one has not noticed yet. */
export class SignedOutError extends Error {
  constructor() {
    super('You signed out in another tab. This change was not saved.')
  }
}

/** Which sign-in ended when this database was cleared. Null when it is still in use. */
export type SignOutMark = { signIn: string | null }

export const signOutMark = (db: Pick<Transaction, 'getOptional'>): Promise<SignOutMark | null> =>
  db.getOptional<SignOutMark>(
    "select sign_in as signIn from device_state where id = 'signed_out'",
  )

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
    if (await signOutMark(tx)) throw new SignedOutError()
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

/**
 * For rows `f` of pending_files: the content can be uploaded. While its attachments row is
 * queued, storage would refuse it, and that change is counted and listed already.
 */
export const FILE_WAITS = `f.error is null and f.dismissed_at is null and not exists (
  select 1 from ps_crud where data ->> 'type' = 'attachments' and data ->> 'id' = f.id
    and data ->> 'op' = 'PUT')`

/** Writing a description makes a transaction every half second. For people it is one change. */
export const QUEUED_COUNT = `(select count(distinct case when data ->> 'type' = 'task_updates'
  then data ->> '$.data.task_id' else tx_id end) from ps_crud)`

/** What was refused, and what builds on it, have the same key: for people it is one change. */
export const REJECTION_KEY = 'coalesce(client_tx_id, id)'
export const UNSENT_KEY = "case reason when 'earlier_refused' then payload ->> 'clientTxId' else id end"

/**
 * For rows `f` of pending_files that failed. When the server refused the row of a file, its
 * content fails too: one thing for people, so it has the key of that refusal.
 */
export const FILE_KEY = `coalesce((select ${REJECTION_KEY} from write_rejections r
  where r.dismissed_at is null and exists (
    select 1 from json_each(case when json_valid(r.payload) then r.payload else '{}' end, '$.ops') o
    where case o.type when 'object' then o.value ->> 'table' = 'attachments' and o.value ->> 'id' = f.id end)
  limit 1), f.id)`

/** How many saved changes wait to be uploaded. */
export async function pendingChanges(db: Pick<Transaction, 'get'>): Promise<number> {
  const { n } = await db.get<{ n: number }>(`select ${QUEUED_COUNT} as n`)
  return n
}

/** Changes and files that exist only on this device: queued, or set aside and not dismissed. */
export async function countUnsent(db: Pick<Transaction, 'get'>): Promise<number> {
  const { n } = await db.get<{ n: number }>(
    `select (select count(distinct ${UNSENT_KEY}) from unsent_changes where dismissed_at is null)
      + (select count(*) from pending_files f
        where (f.error is not null and f.dismissed_at is null) or (${FILE_WAITS})) as n`,
  )
  return n + (await pendingChanges(db))
}

/**
 * Deletes every row for a sign-out, and makes later writes fail. Text that was just typed is saved
 * before, and counts also if that is not possible yet. Counts in the same transaction, so that no
 * other tab can save a change in between: with any unsent change it does nothing, unless `discard`. `pending` is null if they cannot be counted.
 * `signIn` is the Account.signIn that ends.
 */
export async function clearForSignOut(
  db: CommonPowerSyncDatabase,
  discard: boolean,
  signIn: string | null,
): Promise<{ cleared: boolean; pending: number | null }> {
  if (!discard) await saveTyped(db)
  return db.writeTransaction(async (tx) => {
    const saved = await countUnsent(tx).catch((error: unknown) => {
      if (discard) return null
      throw error
    })
    const pending = saved === null ? null : saved + unsavedTexts(db)
    if (pending && !discard) return { cleared: false, pending }
    await tx.execute('select powersync_clear(1)') // 1: also the local-only tables
    await tx.execute("insert into device_state (id, at, sign_in) values ('signed_out', ?, ?)", [
      new Date().toISOString(),
      signIn,
    ])
    return { cleared: true, pending }
  })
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

export type UnsentReason = 'invalid' | 'too_large' | 'incomplete' | 'earlier_refused'

/**
 * Takes a transaction that can never be uploaded off the queue, so that later ones
 * can go, and keeps it in unsent_changes for its author to see.
 */
export async function setAside(db: CommonPowerSyncDatabase, upload: Upload, reason: UnsentReason) {
  const { clientTxId: id } = upload.body
  await db.writeTransaction(async (tx) => {
    if (await signOutMark(tx)) throw new SignedOutError()
    // The app may have closed between the two steps last time.
    if (await tx.getOptional('select id from unsent_changes where id = ?', [id])) return
    await tx.execute(
      'insert into unsent_changes (id, reason, payload, created_at) values (?, ?, ?, ?)',
      [id, reason, upload.json, new Date().toISOString()],
    )
  })
  await upload.complete()
}

/** Rows of a description that build on refused ones. They are kept as unsent, with the clientTxId of those. */
export async function keepBuiltOnRefused(tx: Transaction, clientTxId: string, ops: WriteOp[]) {
  await tx.execute('insert into unsent_changes (id, reason, payload, created_at) values (?, ?, ?, ?)', [
    crypto.randomUUID(),
    'earlier_refused' satisfies UnsentReason,
    JSON.stringify({ clientTxId, ops }),
    new Date().toISOString(),
  ])
}

/**
 * After the server refused `upload`, and before it leaves the queue. If it had text of a description,
 * what is queued for that description builds on text that nobody else has. The server would refuse most
 * of it, but not a row that only deletes, so all of it is set aside. description.ts then starts again
 * from the server's text. Doing it twice changes nothing.
 */
export async function setDescriptionsAside(db: CommonPowerSyncDatabase, { body }: Upload) {
  const refused = body.ops.filter(({ op, table }) => op === 'PUT' && table === 'task_updates')
  if (refused.length === 0) return
  const { clientTxId } = body
  const mark = async (tx: Transaction, { id, data }: WriteOp) => {
    await tx.execute('insert into refused_rows (id, task_id, client_tx_id) values (?, ?, ?)', [
      id,
      String(data?.task_id),
      clientTxId,
    ])
  }
  await db.writeTransaction(async (tx) => {
    if (await signOutMark(tx)) throw new SignedOutError()
    // Done before the app closed or failed. What is queued since then builds on the server's text.
    if (await tx.getOptional('select id from refused_rows where id = ?', [refused[0]!.id])) return
    for (const row of refused) await mark(tx, row)
    const queued = await tx.getAll<{ id: number; data: string }>(
      `select id, data from ps_crud where data ->> 'type' = 'task_updates' and data ->> 'op' = 'PUT'
        and data ->> '$.data.task_id' in (select value from json_each(?))
        and data ->> 'id' not in (select value from json_each(?)) order by id`,
      [JSON.stringify(refused.map(({ data }) => data?.task_id)), JSON.stringify(refused.map(({ id }) => id))],
    )
    if (queued.length === 0) return
    const later = queued.map(({ data }): WriteOp => {
      const { op, id, type, data: values } = JSON.parse(data)
      return { op, table: type, id, data: values }
    })
    for (const row of later) await mark(tx, row)
    await keepBuiltOnRefused(tx, clientTxId, later)
    for (const { id } of queued) {
      await tx.execute('delete from ps_crud where id = ?', [id])
      await tx.execute('delete from upload_ids where id = ?', [String(id)])
    }
  })
}

type QueuedRow = { id: number; tx_id: number; data: string }
type UnsentRow = Record<'id' | 'reason' | 'payload' | 'created_at' | 'dismissed_at', string | null>

const FILE_COLUMNS = [
  ...['id', 'org_id', 'project_id', 'task_id', 'name', 'size', 'mime_type', 'path'],
  ...['error', 'created_at', 'dismissed_at'],
]
type FileRow = Record<string, string | number | null>

/** `all`: none of the changes that were not uploaded yet could be read. */
export type Lost = false | 'partly' | 'all'

export type RescuedQueue = {
  queue: QueuedRow[]
  uploadIds: { id: string; client_tx_id: string }[]
  unsent: UnsentRow[]
  files: FileRow[]
  lost: Lost
}

/** Reads what exists only on this device from a damaged database, as far as that is possible. */
export async function rescueQueue(db: { database: DBAdapter }): Promise<RescuedQueue> {
  // Not through db itself, which waits for a start that may have failed.
  const { database } = db
  // One by one, because each can be damaged alone.
  const { rows, incomplete, unreadable } = await rescueRows(database)
  const uploadIds = await database
    .getAll<{ id: string; client_tx_id: string }>(
      "select id, data ->> 'client_tx_id' as client_tx_id from ps_data_local__upload_ids",
    )
    .catch(() => null)
  const unsent = await database
    .getAll<UnsentRow>(
      `select id, data ->> 'reason' as reason, data ->> 'payload' as payload,
        data ->> 'created_at' as created_at, data ->> 'dismissed_at' as dismissed_at
      from ps_data_local__unsent_changes`,
    )
    .catch(() => null)

  const files = await database
    .getAll<FileRow>(
      `select id, ${FILE_COLUMNS.slice(1).map((name) => `data ->> '${name}' as ${name}`).join(', ')}
        from ps_data_local__pending_files`,
    )
    // A database from before there were files.
    .catch((error: unknown) => (/no such table/.test(String(error)) ? [] : null))

  const aside = [...transactionsOf(rows)]
    .filter(([txId]) => incomplete.has(txId))
    .map(([, part]): UnsentRow => {
      const known = uploadIds?.find(({ id }) => id === String(part[0]!.id))
      const id = known?.client_tx_id ?? crypto.randomUUID()
      const ops = part.map((row): WriteOp => {
        const { op, id: rowId, type, data } = JSON.parse(row.data)
        return { op, table: type, id: rowId, data }
      })
      const payload = JSON.stringify({ clientTxId: id, ops })
      const now = new Date().toISOString()
      return { id, reason: 'incomplete', payload, created_at: now, dismissed_at: null }
    })
    // Already listed if the app closed between the two steps of setAside.
    .filter(({ id }) => !unsent?.some((row) => row.id === id))
  return {
    queue: rows.filter((row) => !incomplete.has(row.tx_id)),
    uploadIds: uploadIds ?? [],
    unsent: [...(unsent ?? []), ...aside],
    files: files ?? [],
    lost:
      unreadable && rows.length === 0
        ? 'all'
        : (unreadable || !uploadIds || !unsent || !files) && 'partly',
  }
}

/** The most rows looked up one by one around damaged pages. */
const MAX_LOOKUPS = 5_000

/** `incomplete`: transactions next to an unreadable row, which may have been theirs. */
async function rescueRows(database: DBAdapter) {
  const columns = 'select id, tx_id, data from ps_crud'
  const usable = ({ data }: QueuedRow) => {
    try {
      return typeof JSON.parse(data).id === 'string'
    } catch {
      return false
    }
  }
  const found = new Map<number, QueuedRow>()
  const bad = new Set<number>()
  const add = (row: QueuedRow) => (usable(row) ? found.set(row.id, row) : bad.add(row.id))

  try {
    for (const row of await database.getAll<QueuedRow>(`${columns} order by id`)) add(row)
  } catch {
    /** From one end until the first damaged page. The last id it could read. */
    const walk = async (next: string, from: number) => {
      let last: number | null = null
      try {
        for (;;) {
          const row: QueuedRow | null = await database.getOptional<QueuedRow>(`${columns} ${next} limit 1`, [
            last ?? from,
          ])
          if (!row) return last
          add(row)
          last = row.id
        }
      } catch {
        return last
      }
    }
    const first = await walk('where id > ? order by id', 0)
    const last = await walk('where id < ? order by id desc', Number.MAX_SAFE_INTEGER)
    const highest = await database
      .getOptional<{ seq: number }>("select seq from sqlite_sequence where name = 'ps_crud'")
      .catch(() => null)
    const end = last ?? (highest ? highest.seq + 1 : (first ?? 0) + MAX_LOOKUPS)
    for (let id = Math.max((first ?? 0) + 1, end - MAX_LOOKUPS); id < end; id += 1) {
      try {
        const row = await database.getOptional<QueuedRow>(`${columns} where id = ?`, [id])
        if (row) add(row)
      } catch {
        bad.add(id)
      }
    }
    // Something could not be read, even if every row that was looked up could.
    if (bad.size === 0) bad.add(end)
  }

  const rows = [...found.values()].sort((a, b) => a.id - b.id)
  const incomplete = new Set(
    rows.filter(({ id }) => bad.has(id - 1) || bad.has(id + 1)).map((row) => row.tx_id),
  )
  return { rows, incomplete, unreadable: bad.size > 0 }
}

function transactionsOf(rows: QueuedRow[]) {
  const transactions = new Map<number, QueuedRow[]>()
  for (const row of rows) transactions.set(row.tx_id, [...(transactions.get(row.tx_id) ?? []), row])
  return transactions
}

/** Puts a rescued queue in an empty database: the same transactions in the same order. */
export async function restoreQueue(db: CommonPowerSyncDatabase, rescued: RescuedQueue) {
  for (const rows of transactionsOf(rescued.queue).values()) {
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
  for (const file of rescued.files) {
    await db.execute(
      `insert into pending_files (${FILE_COLUMNS.join(', ')}) values (${FILE_COLUMNS.map(() => '?').join(', ')})`,
      FILE_COLUMNS.map((name) => file[name] ?? null),
    )
  }
}
