import { describe, expect, it } from 'vitest'
import { nameSchema } from './index'

const message = (value: unknown) => nameSchema.safeParse(value).error?.issues[0]?.message

describe('nameSchema', () => {
  it.each(['', '   ', '\t\n'])('rejects the blank name %j with a message', (value) => {
    expect(message(value)).toBe('Enter a name.')
  })

  it('rejects 121 characters with a message', () => {
    expect(message('a'.repeat(121))).toBe('Use 120 characters or fewer.')
  })

  it.each([undefined, null, 42])('rejects the non-text value %j with a message', (value) => {
    expect(message(value)).toBe('Enter a name.')
  })

  it('rejects a NUL character, which the database cannot store', () => {
    expect(message('Ac\u0000me')).toBe('This name has a character that cannot be used.')
  })

  it('accepts 1 and 120 characters', () => {
    expect(nameSchema.parse('a')).toBe('a')
    expect(nameSchema.parse('a'.repeat(120))).toBe('a'.repeat(120))
  })

  it('trims before measuring', () => {
    expect(nameSchema.parse('  Ops ')).toBe('Ops')
    expect(nameSchema.parse(` ${'a'.repeat(120)} `)).toBe('a'.repeat(120))
  })
})
