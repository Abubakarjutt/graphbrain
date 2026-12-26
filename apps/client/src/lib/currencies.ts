/** To choose from, by name. `current` is always among them. */
export function currencies(current?: string) {
  const names = new Intl.DisplayNames('en', { type: 'currency' })
  return [...new Set([...(current ? [current] : []), ...Intl.supportedValuesOf('currency')])]
    .map((code) => ({ code, name: names.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
