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
