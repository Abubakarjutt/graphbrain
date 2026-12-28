// Descriptions save what is typed every half second. Here others can have it saved at once: before a
// change that can take away the right to it, and before a sign-out.

type Open = { flush: () => Promise<void>; unsaved: () => boolean }
/** By database: the descriptions that are open in this tab. */
const open = new WeakMap<object, Set<Open>>()

export function addOpen(db: object, one: Open): () => void {
  const all = open.get(db) ?? new Set()
  open.set(db, all.add(one))
  return () => void all.delete(one)
}

/** Never fails. `unsavedTexts` says what is left. */
export async function saveTyped(db: object): Promise<void> {
  await Promise.all([...(open.get(db) ?? [])].map((one) => one.flush()))
}

export const unsavedTexts = (db: object): number => [...(open.get(db) ?? [])].filter((one) => one.unsaved()).length
