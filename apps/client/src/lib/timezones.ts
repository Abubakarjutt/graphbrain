/** This device's zone, unless it has none that the server knows by name. */
export function deviceTimezone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return zone?.includes('/') && !zone.startsWith('Etc/') ? zone : 'UTC'
}

/** To choose from. `current` is always among them. */
export const timezones = (current = deviceTimezone()) =>
  [...new Set(['UTC', current, ...Intl.supportedValuesOf('timeZone')])].sort()

export const timezoneLabel = (zone: string) => zone.replaceAll('_', ' ')

/** "New York" for America/New_York. */
export const timezoneCity = (zone: string) => timezoneLabel(zone.split('/').at(-1)!)

/** "3:05 PM", or null for a zone this browser does not know. */
export function timeIn(zone: string, at: Date): string | null {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(at)
  } catch {
    return null
  }
}
