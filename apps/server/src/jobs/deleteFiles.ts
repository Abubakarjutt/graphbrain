import type { Sql, TransactionSql } from 'postgres'
import { FILES_PER_REQUEST, type RemoveFiles } from '../storage'

/**
 * Notes the files of these tasks for deletion, in the transaction that deletes the rows: the
 * paths go with them. Returns the paths, for deleteFiles once that is committed.
 */
export async function recordFiles(tx: TransactionSql, taskIds: string[]): Promise<string[]> {
  // A locked task takes no new file, so none is missed.
  await tx`select from tasks where id = any (${taskIds}::uuid[]) order by id for update`
  const files = await tx<{ path: string }[]>`
    insert into files_to_delete (path)
    select path from attachments where task_id = any (${taskIds}::uuid[])
    on conflict (path) do update set path = excluded.path
    returning path`
  return files.map((file) => file.path)
}

/**
 * Removes recorded files from storage and forgets those that are gone. Never throws: what
 * stays recorded is for the next daily run. Not for use inside a transaction, because
 * storage can be slow.
 */
export async function deleteFiles(
  sql: Sql,
  removeFiles: RemoveFiles,
  paths: string[],
): Promise<void> {
  for (let i = 0; i < paths.length; i += FILES_PER_REQUEST) {
    const some = paths.slice(i, i + FILES_PER_REQUEST)
    try {
      await removeFiles(some)
      await sql`delete from files_to_delete where path = any (${some}::text[])`
    } catch (error) {
      console.error(`Cannot remove ${some.length} files from storage:`, error)
    }
  }
}

/** Everything that is still recorded. */
export async function deleteRecordedFiles(sql: Sql, removeFiles: RemoveFiles): Promise<void> {
  const files = await sql<{ path: string }[]>`select path from files_to_delete order by created_at`
  await deleteFiles(sql, removeFiles, files.map((file) => file.path))
}
