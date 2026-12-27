import { everTyped, loadDescription, plainText } from '@graphbrain/description'

/**
 * What a person wrote in rows of a description that were refused. Those only say what changed, so they
 * are read on a copy of the server's text: the lines that they made or changed. When that text is gone
 * from this device, as after leaving the project, just the letters. Empty when they only deleted.
 */
export function refusedText(server: string[], rows: string[]): string {
  try {
    const before = new Map<string, number>()
    for (const line of plainText(loadDescription(server)).split('\n')) before.set(line, (before.get(line) ?? 0) + 1)
    const doc = loadDescription([...server, ...rows])
    if (doc.store.pendingStructs) return everTyped(rows).join('\n')
    const lines = plainText(doc).split('\n').filter((line) => {
      const left = before.get(line) ?? 0
      before.set(line, left - 1)
      return left <= 0
    })
    // Where text was only taken out of a line, nothing was written that could be lost.
    return everTyped(rows).some((text) => text.trim()) ? lines.join('\n') : ''
  } catch {
    return ''
  }
}
