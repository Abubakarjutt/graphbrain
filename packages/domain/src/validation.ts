import { z } from 'zod'

const missing = 'Enter a name.'

/** A department or person name. The device and the server both check with this. */
export const nameSchema = z
  .string({ error: missing })
  .trim()
  .min(1, { error: missing })
  .max(120, { error: 'Use 120 characters or fewer.' })
  // Postgres cannot store NUL.
  .refine((name) => !name.includes('\u0000'), {
    error: 'This name has a character that cannot be used.',
  })
