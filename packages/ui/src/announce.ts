let timer: ReturnType<typeof setTimeout> | undefined

/** Where a screen reader listens: a modal dialog silences the rest of the page. */
const topLayer = () => [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body

function regionIn(host: Element) {
  const found = host.querySelector<HTMLElement>(':scope > [data-announcer]')
  if (found) return found
  const region = document.createElement('div')
  region.className = 'ui-sr'
  region.dataset.announcer = ''
  region.setAttribute('aria-live', 'polite')
  host.append(region)
  return region
}

/** Has a screen reader say `text` when it is next idle. A newer message replaces an unsaid one. */
export function announce(text: string) {
  const host = topLayer()
  const region = regionIn(host)
  // Emptied first, so that the same message twice is a change both times.
  region.textContent = ''
  clearTimeout(timer)
  timer = setTimeout(() => {
    // A dialog opened or closed meanwhile, for example "Send" closes it and shows a toast.
    if (topLayer() !== host) announce(text)
    else region.textContent = text
  }, 30)
}
