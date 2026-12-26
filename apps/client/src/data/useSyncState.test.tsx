// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { syncStateStore, useSyncState } from './status'

function Badge() {
  const state = useSyncState()
  return <p>{state.kind === 'offline' ? `offline ${state.pending}` : state.kind}</p>
}

it('renders again when the state changes', () => {
  render(<Badge />)
  act(() => syncStateStore.set({ kind: 'offline', pending: 3 }))
  expect(screen.getByText('offline 3')).toBeTruthy()
  act(() => syncStateStore.set({ kind: 'synced' }))
  expect(screen.getByText('synced')).toBeTruthy()
})
