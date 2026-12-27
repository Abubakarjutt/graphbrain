import { z } from 'zod'

export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const
export type Priority = (typeof PRIORITIES)[number]

export const prioritySchema = z.enum(PRIORITIES)

/** When a task is due: a day, in no time zone. */
export const dueDateSchema = z.iso.date({ error: 'Enter a date.' })

export const STATUS_CATEGORIES = ['not_started', 'in_progress', 'finished'] as const
export type StatusCategory = (typeof STATUS_CATEGORIES)[number]

/** What a new project starts with, in order. */
export const DEFAULT_STATUSES: readonly { name: string; category: StatusCategory }[] = [
  { name: 'To do', category: 'not_started' },
  { name: 'In progress', category: 'in_progress' },
  { name: 'In review', category: 'in_progress' },
  { name: 'Done', category: 'finished' },
]

const KEY = /^[A-Z][A-Z0-9]{1,5}$/

/** The start of a task number, such as WEB in WEB-12. */
export const projectKeySchema = z
  .string()
  .regex(KEY, { error: 'Use 2 to 6 capital letters or digits, starting with a letter.' })

/** The initials of a name of several words, otherwise the start of the word. */
export function suggestKey(name: string): string {
  // Without accents, so that Café gives CAF.
  const plain = name.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase()
  const words: string[] = plain.match(/[A-Z0-9]+/g) ?? []
  const first = words.findIndex((word) => /^[A-Z]/.test(word))
  const usable = first < 0 ? [] : words.slice(first)
  const key =
    usable.length > 1
      ? usable.map((word) => word[0]).join('').slice(0, 6)
      : (usable[0]?.slice(0, 3) ?? '')
  return KEY.test(key) ? key : 'PRJ'
}
