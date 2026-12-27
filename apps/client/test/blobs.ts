import type { BlobStore } from '../src/data/blobs'

/** Stands for one device's IndexedDB. `content` is by `<user>/<id>`. */
export function memoryBlobs() {
  const content = new Map<string, Blob>()
  const problems = { put: null as Error | null, clear: null as Error | null, get: null as ((id: string) => void) | null }
  const of = (userId: string): BlobStore => {
    const prefix = `${userId}/`
    const ids = async () =>
      [...content.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
    const remove = async (gone: string[]) => gone.forEach((id) => content.delete(prefix + id))
    return {
      async get(id) {
        problems.get?.(id)
        return content.get(prefix + id) ?? null
      },
      async put(id, blob) {
        if (problems.put) throw problems.put
        content.set(prefix + id, blob)
      },
      delete: remove,
      ids,
      async clear() {
        if (problems.clear) throw problems.clear
        await remove(await ids())
      },
    }
  }
  return { of, content, problems }
}
