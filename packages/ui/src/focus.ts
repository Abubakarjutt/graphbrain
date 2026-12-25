const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled], [type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** What Tab reaches inside `el`, in order. */
export function tabbable(el: Element): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (e) => !e.closest('[hidden]') && (e.checkVisibility?.() ?? true),
  )
}

/** For a keydown handler: Cmd-Enter or Ctrl-Enter presses the submit button of a form inside it. */
export function submitWithModEnter(e: React.KeyboardEvent<HTMLElement>) {
  if (e.defaultPrevented || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return
  const form = (e.target as HTMLElement).closest('form')
  if (!form || !e.currentTarget.contains(form)) return
  e.preventDefault()
  // The button and not requestSubmit(), so that a busy or unavailable button still says no.
  for (const el of form.elements) {
    if (el instanceof HTMLButtonElement && el.type === 'submit') return el.click()
  }
}
