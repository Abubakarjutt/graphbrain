// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Button } from '@graphbrain/ui'
import { expect, it, vi } from 'vitest'
import { setOnline } from '../../test/app'
import { syncStateStore } from '../data/status'
import { OnlineOnly } from './OnlineOnly'

it.each([
  ['the browser is offline', () => setOnline(false), () => setOnline(true)],
  [
    'the server cannot be reached',
    () => syncStateStore.set({ kind: 'offline', pending: 0 }),
    () => syncStateStore.set({ kind: 'synced' }),
  ],
])('disables its child and gives the reason while %s', async (_, disconnect, connect) => {
  const user = userEvent.setup()
  const press = vi.fn()
  render(
    <OnlineOnly reason="Invitations need a connection.">
      <Button onClick={press}>Invite</Button>
    </OnlineOnly>,
  )
  const button = screen.getByRole('button', { name: 'Invite' })
  await user.click(button)
  expect(press).toHaveBeenCalledTimes(1)

  act(disconnect)
  await user.click(button)
  expect(press).toHaveBeenCalledTimes(1)
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(
    'Invitations need a connection.',
  )
  expect(screen.getByRole('tooltip').textContent).toBe('Invitations need a connection.')

  act(connect)
  await user.click(button)
  expect(press).toHaveBeenCalledTimes(2)
})
