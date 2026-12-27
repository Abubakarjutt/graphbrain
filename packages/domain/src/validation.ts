import { z } from 'zod'

const missing = 'Enter a name.'
const tooLong = { error: 'Use 120 characters or fewer.' }
// Postgres cannot store NUL.
const storable = (text: string) => !text.includes('\u0000')

/** A department or person name. The device and the server both check with this. */
export const nameSchema = z
  .string({ error: missing })
  .trim()
  .min(1, { error: missing })
  .max(120, tooLong)
  .refine(storable, { error: 'This name has a character that cannot be used.' })

/** A job title. Nothing but spaces is no title: null. */
export const titleSchema = z
  .string()
  .trim()
  .max(120, tooLong)
  .refine(storable, { error: 'This title has a character that cannot be used.' })
  .transform((title) => title || null)

/** Of a task. */
export const taskTitleSchema = z
  .string({ error: 'Enter a title.' })
  .trim()
  .min(1, { error: 'Enter a title.' })
  .max(500, { error: 'Use 500 characters or fewer.' })
  .refine(storable, { error: 'This title has a character that cannot be used.' })

/** UTC or the name of a place, such as Asia/Karachi. Postgres refuses offsets and Etc/Unknown. */
export const timezoneSchema = z.string().refine(
  (zone) => {
    if (zone === 'UTC') return true
    if (!/^[A-Z][A-Za-z_]+\//.test(zone) || zone.startsWith('Etc/')) return false
    try {
      return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }))
    } catch {
      return false
    }
  },
  { error: 'Choose a time zone from the list.' },
)

/** A currency code, such as PKR. */
export const currencySchema = z.string().regex(/^[A-Z]{3}$/, { error: 'Choose a currency from the list.' })
