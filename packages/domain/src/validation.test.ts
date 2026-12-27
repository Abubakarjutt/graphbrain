import { describe, expect, it } from 'vitest'
import { currencySchema, nameSchema, taskTitleSchema, timezoneSchema, titleSchema } from './index'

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

describe('titleSchema', () => {
  it('trims, and takes nothing for no title', () => {
    expect(titleSchema.parse('  Designer ')).toBe('Designer')
    expect(titleSchema.parse('   ')).toBeNull()
  })

  it('refuses 121 characters and NUL', () => {
    expect(titleSchema.safeParse('x'.repeat(120)).success).toBe(true)
    expect(titleSchema.safeParse('x'.repeat(121)).success).toBe(false)
    expect(titleSchema.safeParse('a\u0000b').success).toBe(false)
  })
})

describe('timezoneSchema', () => {
  it.each(['UTC', 'Asia/Karachi', 'America/Argentina/Buenos_Aires'])('takes %s', (zone) => {
    expect(timezoneSchema.safeParse(zone).success).toBe(true)
  })

  it.each(['', '+05:00', 'Etc/Unknown', 'Etc/GMT+5', 'Mars/Olympus', 'Asia/karachi '])('refuses "%s"', (zone) => {
    expect(timezoneSchema.safeParse(zone).success).toBe(false)
  })
})

describe('currencySchema', () => {
  it('takes three capitals, as the database does', () => {
    expect(currencySchema.safeParse('PKR').success).toBe(true)
    for (const code of ['', 'pkr', 'PK', 'PKRS', 'P1R']) expect(currencySchema.safeParse(code).success).toBe(false)
  })
})

describe('taskTitleSchema', () => {
  it('takes what the database takes, without the spaces around it', () => {
    expect(taskTitleSchema.parse('  Fix login ')).toBe('Fix login')
    expect(taskTitleSchema.parse('a'.repeat(500))).toHaveLength(500)
  })

  it.each([
    ['   ', 'Enter a title.'],
    ['a'.repeat(501), 'Use 500 characters or fewer.'],
    ['a\u0000b', 'This title has a character that cannot be used.'],
  ])('refuses %j', (title, message) => {
    expect(taskTitleSchema.safeParse(title).error?.issues[0]?.message).toBe(message)
  })
})
