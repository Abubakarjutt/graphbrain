// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { company, person, setupApp } from '../../test/app'
import { addDepartment } from '../../test/db'
import type { DataState } from '../data/client'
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
    async unregister() {
      log.push('unregister')
    },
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
    controller: { postMessage() {} },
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

  describe('and cannot store a new one', () => {
    const page = (version: string) => `<html><head><meta name="version" content="${version}" /></head></html>`
    const serve = (answer: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(answer))
    beforeEach(() => void (document.head.innerHTML = '<meta name="version" content="aa11">'))
    afterEach(() => void (document.head.innerHTML = ''))

    it('takes it from the web server, without the service worker', async () => {
      const { log } = browser()
      serve(async () => new Response(page('bb22')))
      expect(await reloadToUpdate({ required: true })).toBe('reloading')
      expect(log).toEqual(['look', 'unregister', 'reload'])
    })

    it.each([
      ['none', async () => new Response(page('aa11'))],
      ['failed', async () => new Response('', { status: 503 })],
      ['failed', async () => new Response('<h1>Log in to the Wi-Fi</h1>')],
      ['failed', async () => Promise.reject(new TypeError('offline'))],
    ] as const)('says why it stays: %s', async (why, answer) => {
      const { log } = browser()
      serve(answer)
      expect(await reloadToUpdate({ required: true })).toBe(why)
      expect(log).toEqual(['look'])
    })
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
    return { ...app, ...page, ...browser() }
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

  it('asks before a client that is too old loses what is not uploaded', async () => {
    const { user, log, client, db } = await open('memory_only')
    await act(async () => void (await addDepartment(db(), 'd1')))
    act(() => client.state.set({ ...client.state.get(), updateRequired: true } as DataState))
    expect(await screen.findByText(/will be lost when you reload/)).toBeTruthy()
    expect(screen.queryByText(/Your changes are kept/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Reload to update' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(log).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Reload to update' }))
    await user.click(await screen.findByRole('button', { name: 'Reload and lose them' }))
    await waitFor(() => expect(log).toEqual(['look']))
  })

  it('does not ask where they are kept', async () => {
    const { client, db } = await open('persistent')
    await act(async () => void (await addDepartment(db(), 'd1')))
    act(() => client.state.set({ ...client.state.get(), updateRequired: true } as DataState))
    expect(await screen.findByText(/Your changes are kept on this device/)).toBeTruthy()
  })

  describe('in the sync badge', () => {
    async function openBadge(storageStatus: 'persistent' | 'memory_only') {
      const app = await open(storageStatus)
      await act(async () => void (await addDepartment(app.db(), 'd1')))
      act(() => {
        app.client.state.set({ ...app.client.state.get(), updateRequired: true } as DataState)
        syncStateStore.set({ kind: 'attention', count: 1 })
      })
      const popover = () => within(screen.getByRole('dialog', { name: 'Sync status' }))
      await app.user.click(await screen.findByRole('button', { name: 'Needs attention' }))
      const press = () => app.user.click(popover().getByRole('button', { name: 'Reload to update' }))
      return { ...app, popover, press }
    }

    it('asks before it loses what is not uploaded, and then says why it stays', async () => {
      const { user, log, popover, press } = await openBadge('memory_only')
      expect(await popover().findByText(/will be lost when you reload/)).toBeTruthy()
      expect(popover().queryByText(/will upload then/)).toBeNull()
      await press()
      await user.click(await screen.findByRole('button', { name: 'Cancel' }))
      expect(log).toEqual([])
      const badge = screen.getByRole('button', { name: 'Needs attention' })
      await waitFor(() => expect(document.activeElement).toBe(badge))
      await user.click(badge)
      await press()
      await user.click(await screen.findByRole('button', { name: 'Reload and lose them' }))
      expect(await popover().findByText(/could not be loaded/)).toBeTruthy()
      expect(log).toEqual(['look'])
    })

    it('gets the new version, and asks nothing where changes are kept', async () => {
      const { log, registration, popover, press } = await openBadge('persistent')
      expect(await popover().findByText(/1 change on this device will upload then/)).toBeTruthy()
      registration.newer = true
      await press()
      await waitFor(() => expect(log).toEqual(['look', 'activate', 'reload']))
    })

    it('waits for another tab with something unsaved', async () => {
      const { log, registration, waiting, popover, press } = await openBadge('persistent')
      const tab = new BroadcastChannel('graphbrain-update')
      onTestFinished(() => tab.close())
      tab.onmessage = ({ data }) => data === 'in use?' && tab.postMessage('in use')
      registration.waiting = waiting
      await press()
      expect(await popover().findByText(/Another Graphbrain tab has something open/)).toBeTruthy()
      expect(log).toEqual([])
    })
  })

  it.each(['Save', 'Cancel'])('no longer counts the settings after %s', async (button) => {
    const { user, saved } = await open('persistent')
    await act(() => followUpdates())
    await user.click(screen.getByRole('link', { name: 'Settings' }))
    await user.type(await screen.findByLabelText('Company name'), '!')
    expect(inUse()).toBe(true)
    await user.click(screen.getByRole('button', { name: button }))
    await saved()
    await waitFor(() => expect(inUse()).toBe(false))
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
