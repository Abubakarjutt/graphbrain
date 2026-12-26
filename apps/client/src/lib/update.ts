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
/** In this tab: the worker's version that it already reloaded for. */
const RELOADED_FOR = 'graphbrain.reloaded-for'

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
  // `data-unsaved` is for a form that stays on the page after it is saved.
  const unsaved = [...touched].some((form) => form.dataset.unsaved !== 'false')
  return unsaved || document.querySelector('dialog[open], [aria-busy="true"]') !== null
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

const VERSION = /<meta name="version" content="(\w+)"/

/** Of the page in this tab. build/serviceWorker.ts puts it in. */
const pageVersion = () => document.querySelector<HTMLMetaElement>('meta[name="version"]')?.content

/** Of the page on the web server. The service worker does not answer for this address. */
async function servedVersion(): Promise<string | undefined> {
  const response = await fetch('/index.html', { cache: 'reload' })
  return response.ok ? VERSION.exec(await response.text())?.[1] : undefined
}

/** Of the service worker that answers this tab. */
function workerVersion(worker: ServiceWorker): Promise<string | undefined> {
  const { port1, port2 } = new MessageChannel()
  const answer = new Promise<string>((resolve) => {
    port1.onmessage = ({ data }) => resolve(data as string)
  })
  worker.postMessage('version?', [port2])
  return within(FIND_MS, answer).finally(() => port1.close())
}

/** The page can come from the version before, when another tab changed it at that moment. */
async function checkVersion(worker: ServiceWorker) {
  const version = await workerVersion(worker)
  const page = pageVersion()
  if (!version || !page || version === page) return
  // Once only: a page that differs for another reason would reload for ever.
  if (sessionStorage.getItem(RELOADED_FOR) === version) return
  sessionStorage.setItem(RELOADED_FOR, version)
  updateStore.set('replaced')
}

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
    if (data === 'replaced') updateStore.set('replaced')
  })
  let controlled = sw.controller !== null
  sw.addEventListener('controllerchange', () => {
    if (controlled && !reloading) updateStore.set('replaced')
    // The first worker of a page that came from the web server is mostly, not always, of its version.
    else if (!controlled && sw.controller) void checkVersion(sw.controller)
    controlled = true
  })
  if (sw.controller) void checkVersion(sw.controller)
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
 * Why it did not reload: something is unsaved in another tab, the new version could not be
 * fetched, or there is none.
 */
export type NotReloaded = 'blocked' | 'failed' | 'none'

/**
 * Reloads into the newest version, which it looks for first unless one is known. `required` is
 * for when this version is of no use any more: a new one that cannot be stored for offline use
 * is then loaded from the network, and a reload that would change nothing does not happen.
 */
export async function reloadToUpdate({ required = false } = {}): Promise<'reloading' | NotReloaded> {
  const sw = workers()
  const registration = sw && (await within(FIND_MS, sw.getRegistration()))
  const replaced = updateStore.get() === 'replaced'
  if (registration && !registration.waiting && !replaced) {
    await within(DOWNLOAD_MS, registration.update().then(() => downloaded(registration)))
  }
  if (registration?.waiting) {
    if (await othersInUse()) return 'blocked'
    reloading = true
    if (await activate(registration)) return reload()
    reloading = false
    return 'failed'
  }
  if (!required || replaced) return reload()

  if (registration?.installing) return 'failed' // a slow connection
  const served = await within(DOWNLOAD_MS, servedVersion())
  if (!served) return 'failed'
  if (served === pageVersion()) return 'none'
  if (await othersInUse()) return 'blocked'
  await registration?.unregister()
  tabs().postMessage('replaced') // the others get no `controllerchange`
  return reload()
}

function reload() {
  reloading = true
  location.reload()
  return 'reloading' as const
}

/** Until the download has ended, well or not: a worker that failed is `redundant`, and not `waiting`. */
const downloaded = ({ installing }: ServiceWorkerRegistration) =>
  new Promise<void>((resolve) => {
    if (!installing) return resolve()
    installing.addEventListener('statechange', () => resolve())
  })
