import { describe, expect, it } from 'vitest'
import {
  DEFAULT_STATUSES,
  PRIORITIES,
  projectKeySchema,
  STATUS_CATEGORIES,
  suggestKey,
} from './index'

describe('priorities and statuses', () => {
  it('are the ones in the plan', () => {
    expect(PRIORITIES).toEqual(['none', 'low', 'medium', 'high', 'urgent'])
    expect(STATUS_CATEGORIES).toEqual(['not_started', 'in_progress', 'finished'])
    expect(DEFAULT_STATUSES).toEqual([
      { name: 'To do', category: 'not_started' },
      { name: 'In progress', category: 'in_progress' },
      { name: 'In review', category: 'in_progress' },
      { name: 'Done', category: 'finished' },
    ])
  })
})

describe('projectKeySchema', () => {
  it.each(['AB', 'WEB', 'A1', 'ABCDEF'])('accepts %s', (key) => {
    expect(projectKeySchema.parse(key)).toBe(key)
  })

  it.each(['', 'A', 'ABCDEFG', '1AB', 'web', 'A-B', 'A B', 'ÄB', 'AB\n'])('refuses %j', (key) => {
    expect(projectKeySchema.safeParse(key).success).toBe(false)
  })
})

describe('suggestKey', () => {
  it.each([
    ['Website', 'WEB'],
    ['Mobile app', 'MA'],
    ['  q3 -- marketing plan ', 'QMP'],
    ['One two three four five six seven', 'OTTFFS'],
    ['2026 Audit', 'AUD'],
    ['Café', 'CAF'],
    ['Go', 'GO'],
  ])('%j -> %s', (name, key) => {
    expect(suggestKey(name)).toBe(key)
  })

  it.each(['', 'X', '2026', '!!!', 'مشروع'])('falls back when %j gives no key', (name) => {
    expect(suggestKey(name)).toBe('PRJ')
  })
})
