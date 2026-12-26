// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { company, person, setupApp } from '../../test/app'
import { syncStateStore } from '../data/status'
import { followUpdates, inUse, reloadToUpdate, updateAtStart, updateStore } from './update'

/** What a browser does, as far as src/lib/update.ts sees it. e2e/offline.spec.ts has real ones. */
function browser({ online = true } = {}) {
  const log: string[] = []
  const events = new EventTarget()
  const registration = Object.assign(new EventTarget(), {
    active: {},
    waiting: null as { postMessage(message: string): void } | null,
    installing: null as EventTarget | null,
    /** Whether the server has a newer version. */
    newer: false,
    async update() {
      log.push('look')
      if (!online) throw new TypeError('offline')
      if (!registration.newer) return
      const worker = new EventTarget()
      registration.installing = worker
      registration.dispatchEvent(new Event('updatefound'))
      setTimeout(() => {
        registration.installing = null
        registration.waiting = waiting
        worker.dispatchEvent(new Event('statechange'))
      }, 5)
    },
  })
  const waiting = {
    postMessage(message: string) {
      log.push(message)
      registration.waiting = null
      events.dispatchEvent(new Event('controllerchange'))
    },
  }
  const container = Object.assign(events, {
    controller: {},
    getRegistration: async () => registration,
    register: async () => registration,
  })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  vi.stubGlobal('location', { protocol: 'https:', reload: () => void log.push('reload') })
  return { log, registration, waiting, container }
}

beforeEach(() => updateStore.set('none'))
afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('starting', () => {
  it('goes on when no version waits, or when there are no service workers', async () => {
    const { log } = browser()
    expect(await updateAtStart()).toBe(false)
    expect(log).toEqual([])
    vi.stubGlobal('location', { protocol: 'app:' }) // the Mac app
    expect(await updateAtStart()).toBe(false)
  })

  it('reloads into one that waits', async () => {
    const { log, registration, waiting } = browser()
    registration.waiting = waiting
    expect(await updateAtStart()).toBe(true)
    expect(log).toEqual(['activate', 'reload'])
  })
})

describe('an app that is too old to sync', () => {
  it('gets the new version first, because a plain reload starts the stored one', async () => {
    const { log, registration } = browser()
    registration.newer = true
    await reloadToUpdate()
    expect(log).toEqual(['look', 'activate', 'reload'])
  })

  it('reloads anyway when there is none, or no connection', async () => {
    for (const online of [true, false]) {
      const { log } = browser({ online })
      await reloadToUpdate()
      expect(log).toEqual(['look', 'reload'])
    }
  })
})

it('says nothing on the first visit, when the worker takes over the page', async () => {
  const { container } = browser()
  container.controller = null as never
  await followUpdates()
  container.dispatchEvent(new Event('controllerchange'))
  expect(updateStore.get()).toBe('none')
})

describe('the notice', () => {
  async function open(storageStatus: 'persistent' | 'memory_only') {
    const app = await setupApp({ storageStatus })
    await app.signIn()
    await app.receive([...company(), person('p1', 'Sunniva Aldergate')])
    const page = app.open('/')
    await screen.findByRole('heading', { name: 'Home' })
    return { ...page, ...browser() }
  }

  it('does not reload where that would delete what is not uploaded', async () => {
    const { user, log } = await open('memory_only')
    act(() => {
      syncStateStore.set({ kind: 'offline', pending: 1 })
      updateStore.set('replaced')
    })
    await user.click(await screen.findByRole('button', { name: 'Reload to update' }))
    expect(log).toEqual([])
    act(() => syncStateStore.set({ kind: 'synced' }))
    await waitFor(() => expect(log).toContain('reload'))
  })

  it('waits for another tab with something unsaved, and says so', async () => {
    const { user, log, registration, waiting } = await open('persistent')
    const tab = new BroadcastChannel('graphbrain-update')
    let unsaved = true
    tab.onmessage = ({ data }) => {
      if (data === 'in use?' && unsaved) tab.postMessage('in use')
    }
    registration.waiting = waiting
    act(() => updateStore.set('ready'))
    await user.click(await screen.findByRole('button', { name: 'Reload to update' }))
    expect(await screen.findByText(/Another Graphbrain tab has something open/)).toBeTruthy()
    expect(log).toEqual([])
    unsaved = false
    await user.click(screen.getByRole('button', { name: 'Reload to update' }))
    await waitFor(() => expect(log).toEqual(['activate', 'reload']))
    tab.close()
  })

  it('tells other tabs what is unsaved here, and follows them once nothing is', async () => {
    const { user, log } = await open('persistent')
    await act(() => followUpdates())
    const tab = new BroadcastChannel('graphbrain-update')
    const answers: unknown[] = []
    tab.onmessage = ({ data }) => answers.push(data)
    await user.click(screen.getByRole('link', { name: 'Settings' }))
    const name = await screen.findByLabelText('Company name')
    expect(inUse()).toBe(false) // a form alone is nothing unsaved
    await user.type(name, '!')
    tab.postMessage('in use?')
    await waitFor(() => expect(answers).toContain('in use'))
    act(() => updateStore.set('replaced'))
    await screen.findByText(/updated in another tab/)
    expect(log).toEqual([])
    await user.click(screen.getByRole('link', { name: 'Home' }))
    await waitFor(() => expect(log).toContain('reload'), { timeout: 3000 })
    tab.close()
  })
})
