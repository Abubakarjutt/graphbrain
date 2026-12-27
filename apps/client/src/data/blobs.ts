/** The content of files on this device, for one account, by attachment id. */
export type BlobStore = {
  get(id: string): Promise<Blob | null>
  put(id: string, blob: Blob): Promise<void>
  delete(ids: string[]): Promise<void>
  ids(): Promise<string[]>
  /** Everything of this account. */
  clear(): Promise<void>
}

const DB = 'graphbrain-files'
const STORE = 'files'

let opening: Promise<IDBDatabase> | null = null

function openStore(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => void request.result.createObjectStore(STORE)
    request.onsuccess = () => {
      const db = request.result
      // The browser closed it, or it is being deleted. The next use opens it again.
      db.onclose = () => (opening = null)
      db.onversionchange = () => {
        db.close()
        opening = null
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch((error: unknown) => {
    opening = null
    throw error
  })
  return opening
}

/** Resolves once it is on disk, and rejects for example when the disk is full. */
async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openStore()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = work(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(request?.result as T)
    tx.onabort = () => reject(tx.error)
  })
}

/** In IndexedDB, which also Firefox and Safari have for files. Shared by all tabs. */
export function browserBlobs(userId: string): BlobStore {
  // [userId, []] comes after every [userId, id]: lists sort after text.
  const mine = () => IDBKeyRange.bound([userId], [userId, []])
  const here = () => typeof indexedDB !== 'undefined'
  return {
    get: async (id) =>
      (here() && (await run<Blob | undefined>('readonly', (store) => store.get([userId, id])))) || null,
    put: async (id, blob) => void (await run('readwrite', (store) => store.put(blob, [userId, id]))),
    delete: (ids) =>
      run('readwrite', (store) => {
        for (const id of ids) store.delete([userId, id])
      }),
    ids: async () => {
      if (!here()) return []
      const keys = await run<IDBValidKey[]>('readonly', (store) => store.getAllKeys(mine()))
      return keys.map((key) => (key as [string, string])[1])
    },
    clear: async () => {
      if (here()) await run('readwrite', (store) => void store.delete(mine()))
    },
  }
}
