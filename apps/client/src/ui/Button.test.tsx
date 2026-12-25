// @vitest-environment jsdom
import '../../test/dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { Button, IconButton } from './Button'

const described = (el: HTMLElement) =>
  document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent

it('does not submit a form unless asked to', async () => {
  const submit = vi.fn((e: React.FormEvent) => e.preventDefault())
  render(
    <form onSubmit={submit}>
      <Button>Edit</Button>
      <Button type="submit">Save</Button>
    </form>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(submit).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(submit).toHaveBeenCalledOnce()
})

it('explains why it is unavailable, stays focusable and does nothing', async () => {
  const click = vi.fn()
  const submit = vi.fn((e: React.FormEvent) => e.preventDefault())
  render(
    <form onSubmit={submit}>
      <Button type="submit" onClick={click} unavailable="You're offline.">
        Invite
      </Button>
    </form>,
  )
  const button = screen.getByRole('button', { name: 'Invite' })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(described(button)).toBe("You're offline.")
  await userEvent.tab()
  expect(document.activeElement).toBe(button)
  await userEvent.keyboard('{Enter} ')
  await userEvent.click(button)
  expect(click).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(screen.getByRole('tooltip').textContent).toBe("You're offline.")
})

it('keeps focus while busy and ignores more clicks', async () => {
  const click = vi.fn()
  const { rerender } = render(<Button onClick={click}>Send</Button>)
  await userEvent.click(screen.getByRole('button'))
  rerender(
    <Button onClick={click} busy>
      Sending…
    </Button>,
  )
  await userEvent.click(screen.getByRole('button'))
  expect(click).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sending…' }))
})

it('names an icon button and shows its tip on keyboard focus until Escape', async () => {
  render(<IconButton icon="x" label="Close" tip="Close (Esc)" />)
  await userEvent.tab()
  const button = screen.getByRole('button', { name: 'Close' })
  expect(document.activeElement).toBe(button)
  expect(screen.getByRole('tooltip').textContent).toBe('Close (Esc)')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('tooltip')).toBeNull()
})

it('waits before showing a tip on hover, and keeps it while the pointer is on it', () => {
  vi.useFakeTimers()
  try {
    render(<IconButton icon="x" label="Close" />)
    fireEvent.pointerEnter(screen.getByRole('button'))
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => vi.advanceTimersByTime(500))
    fireEvent.pointerLeave(screen.getByRole('button'))
    fireEvent.pointerEnter(screen.getByRole('tooltip'))
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.pointerLeave(screen.getByRole('tooltip'))
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.queryByRole('tooltip')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
