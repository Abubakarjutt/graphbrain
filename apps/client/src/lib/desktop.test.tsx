// @vitest-environment jsdom
import { act, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { company, setupApp } from '../../test/app'
import { desktopTokens, keychainStore } from './desktop'
import { problemText } from './problem'

afterEach(() => {
  delete window.desktop
  act(() => keychainStore.set(false))
})

it('tells what to do when the Keychain is denied, and not that something went wrong', async () => {
  // As Electron passes on errors of the main process.
  let refuse = true
  const answer = async () => {
    if (refuse) throw new Error("Error invoking remote method 'token:get': Error: keychain-unavailable")
    return null
  }
  window.desktop = { getToken: answer, setToken: async () => void (await answer()), clearToken: async () => {}, onDeepLink() {} }
  const app = await setupApp()
  await app.signIn()
  await app.receive(company())
  app.open('/c/halden-works')
  await screen.findByRole('heading', { name: 'Home' })

  const tokens = desktopTokens()!
  const error = await act(() => tokens.set('x').catch((error: unknown) => error))
  expect(problemText(error)).toMatch(/Keychain.*open it again/)
  expect((await screen.findByText(/Keychain/)).textContent).toMatch(/open it again/)

  refuse = false
  await act(() => tokens.get())
  expect(screen.queryByText(/Keychain/)).toBeNull()
})
