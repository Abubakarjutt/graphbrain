// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { grant } from '../../test/backend'
import { setupApp } from '../../test/app'
import { deepLinkStore, followDeepLinks } from '../lib/desktop'
import { callbackUrl } from '../lib/paths'

const link = (path: string) => act(() => deepLinkStore.set(path))
const dialog = (name: string) => screen.findByRole('dialog', { name })
const button = (name: string) => within(screen.getByRole('dialog')).getByRole('button', { name })

afterEach(() => {
  deepLinkStore.set(null)
  delete window.desktop
})

async function signedOut(path = '/sign-in') {
  const app = await setupApp()
  await app.client.start()
  return { ...app, ...app.open(path) }
}

describe('a link that opens the Mac app', () => {
  it('opens an invitation only after the person agreed', async () => {
    const { user, at, backend } = await signedOut()
    link('/invite/abc')
    await dialog('Open this invitation?')
    await user.click(button('Cancel'))
    expect(at.path).toBe('/sign-in')
    expect(backend.calls).toEqual([])

    link('/invite/abc')
    await user.click(await screen.findByRole('button', { name: 'Open invitation' }))
    await waitFor(() => expect(at.path).toBe('/invite/abc'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('finishes a sign-in that this app asked for, after it said whose', async () => {
    const { user, at, backend, session } = await signedOut()
    await session.sendLink('ann@example.com', 'graphbrain://auth/callback', '/new-company')
    link('/auth/callback?code=abc')
    expect((await dialog('Finish signing in?')).textContent).toContain('ann@example.com')
    expect(backend.calls.filter((call) => call.includes('pkce'))).toEqual([])
    await user.click(button('Sign in'))
    await waitFor(() => expect(at.path).toBe('/new-company'))
  })

  it.each([
    ['/auth/callback?code=somebody-elses', /where you asked for it/],
    ['/auth/callback?error_code=otp_expired', /has expired/],
  ])('sends nothing for a link that nobody here waits for: %s', async (path, text) => {
    const { user, at, backend } = await signedOut()
    link(path)
    expect((await dialog('This link did not work')).textContent).toMatch(text)
    await user.click(button('OK'))
    expect(at.path).toBe('/sign-in')
    expect(backend.calls).toEqual([])
  })

  it('does not replace whoever is signed in', async () => {
    const app = await setupApp()
    await app.signIn()
    await app.session.sendLink('bob@example.com', 'graphbrain://auth/callback', '/')
    app.backend.refresh = () => ({ status: 200, body: grant('bob') })
    const { user } = app.open('/new-company')
    link('/auth/callback?code=of-bob')
    await dialog('Finish signing in?')
    await user.click(button('Sign in'))
    expect(await screen.findByText(/ann@example.com is still signed in/)).toBeTruthy()
    expect(app.session.account?.userId).toBe('ann')
    expect(await app.tokens.get()).toContain('"userId":"ann"')
  })
})

it('uses the bridge of the Mac app only there', () => {
  expect(callbackUrl()).toBe(`${location.origin}/auth/callback`)
  let send: (path: string, decided: () => void) => void = () => {}
  const none = async () => null
  window.desktop = { getToken: none, setToken: async () => {}, clearToken: async () => {}, onDeepLink: (cb) => (send = cb) }
  expect(callbackUrl()).toBe('graphbrain://auth/callback')
  followDeepLinks()
  const decided = vi.fn()
  send('/invite/abc', decided)
  expect(deepLinkStore.get()).toBe('/invite/abc')
  // Until then the app keeps the link, so that a reload asks again.
  expect(decided).not.toHaveBeenCalled()
  deepLinkStore.set(null)
  expect(decided).toHaveBeenCalledOnce()
})
