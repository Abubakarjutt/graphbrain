const DAY = 24 * 60 * 60 * 1000
const [short, long] = [
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }),
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }),
]

/** The day of a time, on this device's clock: "Jan 8", and "Jan 8, 2025" in another year. */
export function dayOf(at: string, now = Date.now()): string {
  const day = new Date(at)
  return (day.getFullYear() === new Date(now).getFullYear() ? short : long).format(day)
}

/** How long something stays in a bin that is emptied after 30 days: "in 22 days". */
export function goneIn(deletedAt: string, now: number): string {
  const left = Math.ceil((Date.parse(deletedAt) + 30 * DAY - now) / DAY)
  return left > 1 ? `in ${left} days` : left === 1 ? 'in 1 day' : 'soon'
}

// Days without a time, such as due dates: "2027-01-12". They compare with plain <.

const [shortDay, longDay, fullDay] = [
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
  new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }),
]
const zones = new Map<string, Intl.DateTimeFormat>()
function clockOf(timezone: string | null) {
  const key = timezone ?? ''
  let clock = zones.get(key)
  if (!clock) {
    const parts = { year: 'numeric', month: '2-digit', day: '2-digit' } as const
    try {
      clock = new Intl.DateTimeFormat('en', { ...parts, timeZone: timezone ?? undefined })
    } catch {
      clock = new Intl.DateTimeFormat('en', parts) // this browser does not know it
    }
    zones.set(key, clock)
  }
  return clock
}

/** The day it is in a time zone, or on this device's clock without one. */
export function todayIn(timezone: string | null, now: number): string {
  const part = Object.fromEntries(clockOf(timezone).formatToParts(now).map(({ type, value }) => [type, value]))
  return `${part.year}-${part.month}-${part.day}`
}

export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10)

/** The Sunday of its week. */
export const endOfWeek = (day: string) => addDays(day, (7 - new Date(day).getUTCDay()) % 7)

/** "Tuesday, January 12". */
export const dayName = (day: string) => fullDay.format(Date.parse(day))

/** "Jan 14", and "Jan 14, 2028" in another year. */
export const shortDate = (day: string, today: string) =>
  (day.slice(0, 4) === today.slice(0, 4) ? shortDay : longDay).format(Date.parse(day))

/** "Today", "Tomorrow", or the date. `daysLate` is negative before the day. */
export function dueWords(due: string, today: string): { text: string; daysLate: number } {
  const daysLate = Math.round((Date.parse(today) - Date.parse(due)) / DAY)
  return { text: daysLate === 0 ? 'Today' : daysLate === -1 ? 'Tomorrow' : shortDate(due, today), daysLate }
}
