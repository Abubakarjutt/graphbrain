/** Removes these files for good. One that is not there is no error. */
export type RemoveFiles = (paths: string[]) => Promise<void>

/** Private. Files are stored under attachments.path. */
const BUCKET = 'task-files'
/** The most that Supabase Storage takes in one request. */
const BATCH = 1000

/**
 * `secretKey` opens everything in the Supabase project: it stays on the server, and out of
 * logs and errors.
 */
export function createFileRemover(supabaseUrl: string, secretKey: string): RemoveFiles {
  return async (paths) => {
    for (let i = 0; i < paths.length; i += BATCH) {
      const res = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE',
        headers: { apikey: secretKey, 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: paths.slice(i, i + BATCH) }),
        signal: AbortSignal.timeout(20_000),
      })
      if (!res.ok) throw new Error(`Storage refused to remove files: ${res.status}`)
      await res.body?.cancel()
    }
  }
}
