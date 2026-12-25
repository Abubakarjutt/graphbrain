let region: HTMLElement | null = null
let timer: ReturnType<typeof setTimeout> | undefined

/** Has a screen reader say `text` when it is next idle. A newer message replaces an unsaid one. */
export function announce(text: string) {
  if (!region?.isConnected) {
    region = document.createElement('div')
    region.className = 'ui-sr'
    region.setAttribute('aria-live', 'polite')
    document.body.append(region)
  }
  // Emptied first, so that the same message twice is a change both times.
  region.textContent = ''
  clearTimeout(timer)
  timer = setTimeout(() => {
    if (region) region.textContent = text
  }, 30)
}
