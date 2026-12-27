import { randomUUID } from 'node:crypto'
import { clientsIn, compact, type LostText, type StoredRow } from '@graphbrain/description'
import type { Sql, TransactionSql } from 'postgres'

const MINUTE_MS = 60_000
/** Everybody's devices load all rows, and the write API does so while the company waits. */
const MOST_ROWS = 50

type Task = { orgId: string; projectId: string; taskId: string }

/**
 * Puts one row in place of the rows of each description that has over 50 from people older
 * than a minute, or any older than an hour. That row has no deleted text, which goes to the
 * history together with a version.
 *
 * Without a signed-in user: for the database this is no edit, and the row may be large.
 */
export async function compactUpdates(sql: Sql, now: Date): Promise<void> {
  const before = (ms: number) => new Date(now.getTime() - ms)
  const tasks = await sql<Task[]>`
    select org_id as "orgId", project_id as "projectId", task_id as "taskId"
    from task_updates where author_membership_id is not null
    group by org_id, project_id, task_id
    having count(*) filter (where created_at < ${before(MINUTE_MS)}) > ${MOST_ROWS}
      or min(created_at) < ${before(60 * MINUTE_MS)}`
  for (const task of tasks) {
    try {
      await compactTask(sql, task, now)
    } catch (error) {
      console.error(`Compacting the description of task ${task.taskId} failed.`, error)
    }
  }
}

/** The same for one description, whatever the age of its rows. */
export async function compactTask(sql: Sql, task: Task, now: Date): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`select lock_org(${task.orgId})`
    await compactLocked(tx, task, now)
  })
}

async function compactLocked(tx: TransactionSql, task: Task, now: Date) {
  const { news, history, compacted, ids } = await readRows(tx, task)
  if (news.length === 0) return // done meanwhile, or the task is gone

  await keepOwners(tx, task, news)
  const next = compact(history ?? compacted, news.map((row) => row.data))
  const authors = [...new Set(news.map((row) => row.author))]
  await storeHistory(tx, task, next.history)
  await tx`insert into description_versions
      (org_id, project_id, task_id, snapshot, author_membership_ids, at)
    values (${task.orgId}, ${task.projectId}, ${task.taskId}, ${Buffer.from(next.snapshot)},
      ${authors}::uuid[], ${now})`
  if (next.lost.length > 0) await storeLost(tx, task, next.lost, now)
  await replaceRows(tx, task, ids, next.device)
}

/**
 * Forgets everything that was deleted from a description, its versions and what was lost. The
 * text of now stays, and whose client ids are in it. Under the company lock.
 */
export async function purgeHistory(tx: TransactionSql, task: Task): Promise<void> {
  const { news, history, compacted, ids } = await readRows(tx, task)
  // The rows since the last compaction have deleted text too.
  if (ids.length > 0 || history !== null) {
    await keepOwners(tx, task, news)
    const { device } = compact(history ?? compacted, news.map((row) => row.data))
    await storeHistory(tx, task, device)
    await replaceRows(tx, task, ids, device)
  }
  await tx`delete from description_versions where task_id = ${task.taskId}`
  await tx`delete from description_lost_text where task_id = ${task.taskId}`
}

type FromPeople = { data: string; author: string }

async function readRows(tx: TransactionSql, { orgId, projectId, taskId }: Task) {
  const rows = await tx<(StoredRow & { id: string })[]>`
    select id, data, author_membership_id as author from task_updates
    where org_id = ${orgId} and project_id = ${projectId} and task_id = ${taskId}
    order by created_at, id`
  const [history] = await tx<{ data: string }[]>`
    select data from description_history where task_id = ${taskId}`
  return {
    ids: rows.map((row) => row.id),
    news: rows.filter((row): row is FromPeople & { id: string } => row.author !== null),
    history: history?.data ?? null,
    // Only for when there is no history: the gaps in it would replace the text there.
    compacted: rows.find((row) => row.author === null)?.data ?? null,
  }
}

/** Before the rows go that say it. The first to use a client id has it, as in the write API. */
async function keepOwners(tx: TransactionSql, { orgId, projectId, taskId }: Task, rows: FromPeople[]) {
  const owners = new Map<number, string>()
  for (const { data, author } of rows) {
    for (const client of clientsIn(data)) if (!owners.has(client)) owners.set(client, author)
  }
  await tx`insert into description_clients (task_id, client_id, org_id, project_id, membership_id)
    select ${taskId}, client, ${orgId}, ${projectId}, owner
    from unnest(${[...owners.keys()].map(String)}::bigint[], ${[...owners.values()]}::uuid[])
      as o (client, owner)
    on conflict do nothing`
}

async function storeHistory(tx: TransactionSql, { orgId, projectId, taskId }: Task, data: string) {
  await tx`insert into description_history (task_id, org_id, project_id, data)
    values (${taskId}, ${orgId}, ${projectId}, ${data})
    on conflict (task_id) do update set data = excluded.data, updated_at = now()`
}

async function replaceRows(
  tx: TransactionSql,
  { orgId, projectId, taskId }: Task,
  ids: string[],
  data: string,
) {
  await tx`delete from task_updates where id = any (${ids}::uuid[])`
  await tx`insert into task_updates (id, org_id, project_id, task_id, data, author_membership_id)
    values (${randomUUID()}, ${orgId}, ${projectId}, ${taskId}, ${data}, null)`
}

async function storeLost(
  tx: TransactionSql,
  { orgId, projectId, taskId }: Task,
  lost: LostText[],
  now: Date,
) {
  // As in write/apply.ts: jsonb takes neither NUL nor halves of surrogate pairs.
  const clean = (text: string) => text.replace(/[\0\p{Surrogate}]/gu, '\ufffd')
  const rows = lost.map(({ text, line, client }) => ({
    text: clean(text),
    line: line === null ? null : clean(line),
    client,
  }))
  await tx`insert into description_lost_text
      (org_id, project_id, task_id, text, line, author_membership_id, at)
    select ${orgId}, ${projectId}, ${taskId}, l.text, l.line, c.membership_id, ${now}
    from jsonb_to_recordset(${tx.json(rows)}) as l (text text, line text, client bigint)
    left join description_clients c on c.task_id = ${taskId} and c.client_id = l.client`
}
