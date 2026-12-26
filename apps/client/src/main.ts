import { followUpdates, reloadToUpdate, updateAtStart, updateStore } from './lib/update'

/*
 * Only what replaces a version of the app. The app itself is loaded after it, so that a
 * version that fails while it loads can still be replaced. Import nothing else here.
 */
if (!(await updateAtStart())) {
  await import('./start').catch(couldNotStart)
  // Vite's dev server has no service worker.
  if (import.meta.env.PROD) void followUpdates()
}

function couldNotStart(error: unknown) {
  console.error('The app did not start:', error)
  const text = document.createElement('p')
  text.textContent =
    'Graphbrain could not start. This did not delete anything that is stored on this device. ' +
    'If trying again does not help, open Graphbrain in a new tab.'
  const button = document.createElement('button')
  button.textContent = 'Try again'
  button.onclick = async () => {
    // Also when there is nothing newer: it may work the second time.
    if ((await reloadToUpdate({ required: true })) !== 'blocked') location.reload()
    else text.textContent = 'Close the other Graphbrain tabs, then try again.'
  }
  const page = document.createElement('main')
  page.style.cssText = 'padding: 48px 24px; font: 15px/1.5 system-ui; text-align: center'
  page.setAttribute('role', 'alert')
  page.append(text, button)
  document.getElementById('root')!.replaceChildren(page)
  updateStore.subscribe(() => void reloadToUpdate())
}
