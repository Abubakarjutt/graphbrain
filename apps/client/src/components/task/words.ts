import type { Priority } from '@graphbrain/domain'
import { dayOf, shortDate } from '../../lib/days'
import { PRIORITY_NAMES } from '../project/TaskMarks'

const clock = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' })
/** With a plain space: Intl puts a narrow one before "AM". */
const hour = (at: string) => clock.format(new Date(at)).replace(/\s/g, ' ')
const sameDay = (a: string, b: number) => new Date(a).toDateString() === new Date(b).toDateString()
const isNow = (at: string | null, now: number) => at === null || now - Date.parse(at) < 60_000

/** "Just now", "10:42 AM", "Jan 5, 10:42 AM". What is not uploaded has no time yet. */
export function timeOf(at: string | null, now: number): string {
  if (at === null || isNow(at, now)) return 'Just now'
  return sameDay(at, now) ? hour(at) : `${dayOf(at, now)}, ${hour(at)}`
}

/** "Yuki and Idris edited this at 10:42 AM": the last one, and who else did on that day. Null for nobody. */
export function editedBy(
  rows: readonly { id: string; at: string | null }[],
  { me, nameOf, now }: { me: string; nameOf: (id: string) => string | undefined; now: number },
): string | null {
  const time = ({ at }: { at: string | null }) => (at === null ? Infinity : Date.parse(at))
  const sorted = [...rows].sort((a, b) => time(b) - time(a))
  const [last] = sorted
  if (!last) return null
  const name = (id: string) => (id === me ? 'You' : (nameOf(id)?.split(' ')[0] ?? 'Somebody'))
  if (last.at === null || isNow(last.at, now)) return `${name(last.id)} edited this just now`
  const day = Date.parse(last.at)
  const [first, second, ...more] = sorted.filter(({ at }) => at !== null && sameDay(at, day)).map(({ id }) => name(id))
  const who = !second ? first : more.length ? `${first} and ${more.length + 1} others` : `${first} and ${second === 'You' ? 'you' : second}`
  return `${who} edited this ${sameDay(last.at, now) ? `at ${hour(last.at)}` : `on ${dayOf(last.at, now)}`}`
}

type EventWords = { did: string; from?: string; to?: string }
/** One row of `task_events`, whose values are names and not ids. */
export function eventWords(field: string, was: string | null, becomes: string | null, today: string): EventWords {
  const changed = (what: string, show: (value: string | null) => string) => ({
    did: `changed the ${what}`,
    from: show(was),
    to: show(becomes),
  })
  switch (field) {
    case 'title':
      return changed('title', (title) => title ?? '')
    case 'status':
      return changed('status', (name) => name ?? 'one that is gone')
    case 'assignee':
      return changed('assignee', (name) => name ?? 'No one')
    case 'priority':
      return changed('priority', (priority) => PRIORITY_NAMES[priority as Priority] ?? priority ?? '')
    case 'due_date':
      return changed('due date', (day) => (day ? shortDate(day, today) : 'No date'))
    case 'labels':
      return { did: becomes === null ? `removed the label ${was}` : `added the label ${becomes}` }
    case 'deleted':
      return { did: becomes === 'true' ? 'moved this task to the bin' : 'restored this task from the bin' }
    case 'description':
      return { did: 'edited the description' }
    default:
      return { did: 'changed this task' } // from a newer app
  }
}

export const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB` : `${Math.ceil(bytes / 1024)} KB`

/** What stands in the little square: "PDF". */
export const typeOf = (name: string) => /[^.]\.([a-z0-9]{1,4})$/i.exec(name)?.[1]?.toUpperCase() ?? 'FILE'
