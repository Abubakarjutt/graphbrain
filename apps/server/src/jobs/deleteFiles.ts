import type { Sql, TransactionSql } from 'postgres'
import { FILES_PER_REQUEST, type RemoveFiles } from '../storage'

/**
 * The files of these tasks, for deleteFiles once the transaction that deletes the tasks is
 * committed. The database records them itself in files_to_delete when the rows go.
 */
export async function filesOf(tx: TransactionSql, taskIds: string[]): Promise<string[]> {
  // A locked task takes no new file, so none is missed.
  await tx`select from tasks where id = any (${taskIds}::uuid[]) order by id for update`
  const files = await tx<{ path: string }[]>`
    select path from attachments where task_id = any (${taskIds}::uuid[])`
  return files.map((file) => file.path)
}

/**
 * Removes recorded files from storage, except those that a row has. Never throws: what stays
 * recorded is for the next daily run. Not for use inside a transaction, because storage can
 * be slow.
 *
 * A path is forgotten a day after its row was deleted, and removed again until then. Storage
 * asks for the row only when an upload starts, so one can still end after the first removal.
 * While a path is recorded, the database takes no new row for it.
 */
export async function deleteFiles(
  sql: Sql,
  removeFiles: RemoveFiles,
  paths: string[],
): Promise<void> {
  for (let i = 0; i < paths.length; i += FILES_PER_REQUEST) {
    const some = paths.slice(i, i + FILES_PER_REQUEST)
    try {
      const rows = await sql<{ path: string }[]>`
        select path from attachments where path = any (${some}::text[])`
      const held = rows.map((row) => row.path)
      const gone = some.filter((path) => !held.includes(path))
      if (gone.length > 0) await removeFiles(gone)
      // Not the held ones: their rows can be deleted at this moment.
      await sql`delete from files_to_delete where path = any (${gone}::text[])
        and created_at < now() - interval '1 day'`
    } catch (error) {
      console.error(`Cannot remove ${some.length} files from storage:`, error)
    }
  }
}

/** The files of these rows in attachments, which were just deleted. Never throws. */
export async function deleteFilesOfRows(
  sql: Sql,
  removeFiles: RemoveFiles,
  attachmentIds: string[],
): Promise<void> {
  try {
    // The last part of a path is the id.
    const files = await sql<{ path: string }[]>`
      select path from files_to_delete where right(path, 36) = any (${attachmentIds}::text[])`
    await deleteFiles(sql, removeFiles, files.map((file) => file.path))
  } catch (error) {
    console.error('Cannot look up deleted files:', error)
  }
}

/** Everything that is still recorded. */
export async function deleteRecordedFiles(sql: Sql, removeFiles: RemoveFiles): Promise<void> {
  const files = await sql<{ path: string }[]>`select path from files_to_delete order by created_at`
  await deleteFiles(sql, removeFiles, files.map((file) => file.path))
}
