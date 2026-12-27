import type { CommonPowerSyncDatabase, QueryParam } from '@powersync/common'
import { createContext, use, useEffect, useState } from 'react'
import { QUEUED_COUNT } from '../data/queue'

export const DbContext = createContext<CommonPowerSyncDatabase | null>(null)

/** The open database. It can be another one later, so never keep it. */
export function useDb(): CommonPowerSyncDatabase {
  const db = use(DbContext)
  if (!db) throw new Error('No local data here: nobody is signed in.')
  return db
}

/**
 * The rows of a local query, kept up to date. Undefined until they are read. Give every
 * row an `id`: unchanged rows stay the same objects.
 */
export function useRows<Row>(sql: string, parameters: QueryParam[] = []): readonly Row[] | undefined {
  const db = useDb()
  const key = JSON.stringify([sql, parameters])
  const [read, setRead] = useState<{ db: unknown; key: string; rows: readonly Row[] } | null>(null)
  useEffect(() => {
    const [query, values] = JSON.parse(key) as [string, QueryParam[]]
    const watched = db.query<Row>({ sql: query, parameters: values }).differentialWatch()
    const update = () => {
      const { isLoading, error, data } = watched.state
      if (error) console.error('A local query failed:', error)
      else if (!isLoading) {
        setRead((last) =>
          last?.db === db && last.key === key && last.rows === data ? last : { db, key, rows: data },
        )
      }
    }
    const stop = watched.registerListener({ onStateChange: update })
    update()
    return () => {
      stop()
      void watched.close()
    }
  }, [db, key])
  return read?.db === db && read.key === key ? read.rows : undefined
}

/** How many saved changes wait to be uploaded. */
export function usePendingCount(): number {
  return useRows<{ n: number }>(`select 1 as id, ${QUEUED_COUNT} as n`)?.[0]?.n ?? 0
}

/** Whether this device ever received everything. */
export function useHasSynced(): boolean {
  const db = useDb()
  const [synced, setSynced] = useState(false)
  useEffect(() => {
    const update = () => setSynced(db.currentStatus.hasSynced ?? false)
    update()
    return db.registerListener({ statusChanged: update })
  }, [db])
  return synced
}
