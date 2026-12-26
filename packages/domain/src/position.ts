import { z } from 'zod'

// Order on a board or in a list: strings compared by code point, so that moving
// one item changes only that item. Compare with plain <, never localeCompare,
// which ignores case at first; in Postgres, order with collate "C".

// In the order of their character codes. No key ends in the first digit, which
// would leave no room before it.
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const LAST = DIGITS.length - 1

// Room for about 3,000 inserts into one gap.
const MAX_LENGTH = 512

/** For a position a client sends. */
export const positionSchema = z
  .string()
  .max(MAX_LENGTH)
  .regex(/^[0-9A-Za-z]*[1-9A-Za-z]$/)

/**
 * A key after `before` and, when `before` < `after`, ahead of `after`. Null
 * means there is no neighbour on that side. Two devices can produce the same
 * key, so callers sort by (position, id). With equal neighbours the answer goes
 * after both, and may also pass later keys.
 */
export function positionBetween(before: string | null, after: string | null): string {
  if (before === null) return after === null ? middle('', null) : ahead(after)
  if (after === null) return behind(before)
  return before < after ? middle(before, after) : before + middle('', null)
}

// Adding at either end is common, so these step by one digit: a key grows by a
// character about every 60 items, where halving would grow one every 6.
function behind(key: string): string {
  for (let i = 0; i < key.length; i += 1) {
    const digit = DIGITS.indexOf(key[i]!)
    if (digit < LAST) return key.slice(0, i) + DIGITS[digit + 1]
  }
  return key + DIGITS[1]
}

function ahead(key: string): string {
  for (let i = 0; i < key.length; i += 1) {
    const digit = DIGITS.indexOf(key[i]!)
    if (digit === 0) continue
    return key.slice(0, i) + (digit > 1 ? DIGITS[digit - 1] : DIGITS[0]! + DIGITS[LAST])
  }
  throw new Error(`No position comes before ${JSON.stringify(key)}.`)
}

/** Halfway between `a` and `b`, where `a` < `b`, '' is the start and null the end. */
function middle(a: string, b: string | null): string {
  if (b !== null) {
    let same = 0
    while ((a[same] ?? DIGITS[0]) === b[same]) same += 1
    if (same > 0) return b.slice(0, same) + middle(a.slice(same), b.slice(same))
  }
  const low = a ? DIGITS.indexOf(a[0]!) : 0
  const high = b === null ? DIGITS.length : DIGITS.indexOf(b[0]!)
  if (high - low > 1) return DIGITS[Math.round((low + high) / 2)]!
  if (b !== null && b.length > 1) return b[0]!
  return DIGITS[low] + middle(a.slice(1), null)
}
