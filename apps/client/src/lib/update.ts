import { createStore } from '../data/browser'

/*
 * The app starts from the files that the service worker (src/worker/sw.ts) stored, so a new
 * version is not there after a plain reload unless somebody lets it in. That is here:
 * - when the app starts, a version that is waiting is used at once;
 * - while it is open, the person is told, and nothing changes until they reload;
 * - all tabs change together, because the database workers of two versions of the SDK cannot
 *   share one database. So it waits as long as something is unsaved in another tab.
 * Saved changes are in the local database, which none of this touches.
 */

/**
 * `ready`: a new version waits for a reload. `replaced`: another tab let it in, and this one
 * still runs the one before, because something was unsaved here after all.
 */
export type Update = 'none' | 'ready' | 'replaced'
export const updateStore = createStore<Update>('none')

const CHECK_INTERVAL_MS = 60 * 60_000
const FIND_MS = 1000
const ANSWER_MS = 300
const ACTIVATE_MS = 3000
const DOWNLOAD_MS = 30_000

// Not in the Mac app, which has its files on disk, and not in private windows of some browsers.
const workers = () => (/^https?:$/.test(location.protocol) ? navigator.serviceWorker : undefined)

const within = <T>(ms: number, promise: Promise<T>): Promise<T | undefined> =>
  Promise.race([promise.catch(() => undefined), new Promise<undefined>((resolve) => setTimeout(resolve, ms))])

let reloading = false

// What is unsaved in a tab ----------------------------------------------------------

/** Forms that somebody did something in. They stay on the page until they are saved or left. */
const touched = new Set<HTMLFormElement>()
const touch = (e: Event) => {
  const form = (e.target as Element | null)?.closest?.('form')
  if (form) touched.add(form)
}

/** Something typed, a question, or something still running. */
export function inUse(): boolean {
  for (const form of touched) if (!form.isConnected) touched.delete(form)
  return touched.size > 0 || document.querySelector('dialog[open], [aria-busy="true"]') !== null
}

let channel: BroadcastChannel | undefined
const tabs = () => (channel ??= new BroadcastChannel('graphbrain-update'))

/** Whether something is unsaved in another tab. One that the browser has frozen does not answer. */
async function othersInUse(): Promise<boolean> {
  const answered = new Promise<true>((resolve) => {
    const listener = ({ data }: MessageEvent) => {
      if (data !== 'in use') return
      tabs().removeEventListener('message', listener)
      resolve(true)
    }
    tabs().addEventListener('message', listener)
  })
  tabs().postMessage('in use?')
  return (await within(ANSWER_MS, answered)) ?? false
}

// Changing the version ---------------------------------------------------------------

/** True when the waiting version took over, so that a reload gets it. */
async function activate({ waiting }: ServiceWorkerRegistration): Promise<boolean> {
  const sw = workers()
  if (!sw || !waiting) return false
  const changed = new Promise<true>((resolve) =>
    sw.addEventListener('controllerchange', () => resolve(true), { once: true }),
  )
  waiting.postMessage('activate')
  return (await within(ACTIVATE_MS, changed)) ?? false
}

/**
 * Call it before anything else of the app: the page may hold a link that works only once.
 * True when a new version was waiting and the page is reloading into it.
 */
export async function updateAtStart(): Promise<boolean> {
  const sw = workers()
  const registration = sw && (await within(FIND_MS, sw.getRegistration()))
  if (!registration?.waiting || (await othersInUse()) || !(await activate(registration))) return false
  location.reload()
  return true
}

/** Stores the app for offline use and looks for new versions from time to time. */
export async function followUpdates() {
  const sw = workers()
  if (!sw) return
  for (const event of ['input', 'click']) document.addEventListener(event, touch, true)
  tabs().addEventListener('message', ({ data }) => {
    if (data === 'in use?' && inUse()) tabs().postMessage('in use')
  })
  let controlled = sw.controller !== null
  sw.addEventListener('controllerchange', () => {
    // On the first visit the worker takes over a page of its own version.
    if (controlled && !reloading) updateStore.set('replaced')
    controlled = true
  })
  try {
    // Never the browser's cached copy, or new versions would stay unnoticed.
    const registration = await sw.register('/sw.js', { updateViaCache: 'none' })
    const look = () => {
      // Without an active one it is the first version, which does not wait.
      if (registration.waiting && registration.active && updateStore.get() === 'none') updateStore.set('ready')
    }
    const watch = () => registration.installing?.addEventListener('statechange', look)
    registration.addEventListener('updatefound', watch)
    watch()
    look()
    const check = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) registration.update().catch(() => {})
    }
    setInterval(check, CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', check)
  } catch (error) {
    console.error('The app could not be stored for offline use:', error)
  }
}

/**
 * Reloads into the newest version, which it looks for first unless one is known. False when it
 * did not, because something is unsaved in another tab.
 */
export async function reloadToUpdate(): Promise<boolean> {
  const sw = workers()
  const registration = sw && (await within(FIND_MS, sw.getRegistration()))
  if (registration) {
    if (!registration.waiting && updateStore.get() !== 'replaced') {
      await within(DOWNLOAD_MS, registration.update().then(() => downloaded(registration)))
    }
    if (registration.waiting) {
      if (await othersInUse()) return false
      reloading = true
      await activate(registration)
    }
  }
  reloading = true
  location.reload()
  return true
}

const downloaded = ({ installing }: ServiceWorkerRegistration) =>
  new Promise<void>((resolve) => {
    if (!installing) return resolve()
    installing.addEventListener('statechange', () => resolve())
  })
