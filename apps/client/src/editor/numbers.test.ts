import { expect, it } from 'vitest'
import { numbersOf } from './numbers'

const numbers = (...lines: string[]) =>
  numbersOf(
    lines.map((line) => ({
      kind: line.startsWith('n') ? 'number' : line.startsWith('b') ? 'bullet' : 'text',
      indent: Number(line[1] ?? 0),
    })),
  )

it('counts, and starts again after another line', () => {
  expect(numbers('n', 'n', 't', 'n')).toEqual([1, 2, null, 1])
})
it('goes on after lines that are indented further, which have numbers of their own', () => {
  expect(numbers('n', 'n1', 'n1', 'n', 'n1', 'b2', 'n1', 't3', 'n')).toEqual([1, 1, 2, 2, 1, null, 2, null, 3])
})
it('starts again after a line with less indent, and after another kind at the same one', () => {
  expect(numbers('n1', 'n', 'n1', 'b1', 'n1')).toEqual([1, 1, 1, null, 1])
})
it('counts lines that skip an indent', () => {
  expect(numbers('n', 'n8', 'n8', 'n')).toEqual([1, 1, 2, 2])
})
