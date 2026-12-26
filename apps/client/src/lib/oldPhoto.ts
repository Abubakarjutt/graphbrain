import { useEffect, useRef } from 'react'
import { useDataClient } from '../data/client'
import { useRows } from './rows'

/**
 * Deletes your photo from Storage when another one, or none, has taken its place. The copy on
 * the membership is made by the server, so once it has changed no queued change can still be
 * refused and bring the old one back. Storage keeps it if a former company still shows it.
 * A change that syncs while the app is closed is missed.
 */
export function useOldPhotoCleanup(userId: string) {
  const { photos } = useDataClient()
  const rows = useRows<{ id: string; path: string | null }>(
    'select id, avatar_path as path from memberships where user_id = ? order by id',
    [userId],
  )
  const last = useRef(rows)
  useEffect(() => {
    const before = last.current
    last.current = rows
    if (!before || !rows) return
    const inUse = new Set(rows.map(({ path }) => path))
    // Only by a row that is still there: rows also go away at a sign-out.
    const replaced = before.filter(({ id, path }) => path && !inUse.has(path) && rows.some((row) => row.id === id))
    for (const path of new Set(replaced.map((row) => row.path!))) void photos.remove(path)
  }, [rows, photos])
}
