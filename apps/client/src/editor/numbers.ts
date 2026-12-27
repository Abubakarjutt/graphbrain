import { MAX_INDENT, type LineAttributes } from '@graphbrain/description'

/**
 * The number each numbered line shows, null for the others. Lines that are indented further do not end a
 * list; any other line at its indent or before it does.
 */
export function numbersOf(lines: Pick<LineAttributes, 'kind' | 'indent'>[]): (number | null)[] {
  const last = Array<number>(MAX_INDENT + 1).fill(0) // of the list that goes on at each indent
  return lines.map(({ kind, indent }) => {
    last.fill(0, indent + 1)
    last[indent] = kind === 'number' ? last[indent]! + 1 : 0
    return last[indent] || null
  })
}
