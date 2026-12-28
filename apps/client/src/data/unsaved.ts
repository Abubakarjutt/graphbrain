// Descriptions save what is typed every half second. Here others can have it saved at once: before a
// change that can take away the right to it, and before a sign-out.

/** A text with something typed that is not in the database yet. */
type Typed = { flush: () => Promise<void> }
type OfDatabase = { typed: Set<Typed>; last: Promise<void> }
const databases = new WeakMap<object, OfDatabase>()

function of(db: object): OfDatabase {
  const known = databases.get(db) ?? { typed: new Set(), last: Promise.resolve() }
  databases.set(db, known)
  return known
}

/** Also of a description that was closed, until all of it is saved. Doing it twice changes nothing. */
export const addTyped = (db: object, one: Typed) => void of(db).typed.add(one)
export const removeTyped = (db: object, one: Typed) => void of(db).typed.delete(one)

/**
 * Never fails. `unsavedTexts` says what is left. One after the other, so that actions that wait for this
 * go on in the order in which they started.
 */
export function saveTyped(db: object): Promise<void> {
  const known = of(db)
  known.last = known.last.then(async () => {
    await Promise.all([...known.typed].map((one) => one.flush()))
  })
  return known.last
}

export const unsavedTexts = (db: object): number => of(db).typed.size
