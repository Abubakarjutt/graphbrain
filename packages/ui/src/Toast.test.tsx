// @vitest-environment jsdom
import '../test/dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EmptyState } from './EmptyState'
import { ToastProvider, useToast } from './Toast'

const undo = vi.fn()
function Buttons() {
  const toast = useToast()
  return (
    <>
      <button onClick={() => toast('Saved')}>Save</button>
      <button onClick={() => toast('Email copied')}>Copy</button>
      <button onClick={() => toast('Dismissed', { label: 'Undo', run: undo })}>Dismiss</button>
    </>
  )
}
const shown = () => document.querySelector('.ui-toast')?.textContent
const said = () => document.querySelector('[aria-live=polite]')?.textContent
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
  vi.useFakeTimers()
  render(
    <ToastProvider>
      <Buttons />
    </ToastProvider>,
  )
})
afterEach(() => {
  vi.useRealTimers()
})

it('shows and announces one message at a time, then goes', () => {
  fireEvent.click(screen.getByText('Save'))
  wait(3000)
  expect([shown(), said()]).toEqual(['Saved', 'Saved'])
  fireEvent.click(screen.getByText('Copy'))
  wait(3000)
  expect([shown(), said()]).toEqual(['Email copied', 'Email copied'])
  wait(1500)
  expect(shown()).toBeUndefined()
})

it('announces the same message again', () => {
  fireEvent.click(screen.getByText('Save'))
  wait(100)
  fireEvent.click(screen.getByText('Save'))
  expect(said()).toBe('')
  wait(100)
  expect(said()).toBe('Saved')
})

it('stays while the pointer is on it', () => {
  fireEvent.click(screen.getByText('Save'))
  fireEvent.pointerEnter(document.querySelector('.ui-toast')!)
  wait(10_000)
  expect(shown()).toBe('Saved')
  fireEvent.pointerLeave(document.querySelector('.ui-toast')!)
  wait(5000)
  expect(shown()).toBeUndefined()
})

it('speaks inside an open dialog, and on the page once it has closed', () => {
  const dialog = document.createElement('dialog')
  document.body.append(dialog)
  dialog.showModal()
  fireEvent.click(screen.getByText('Save'))
  wait(100)
  expect(dialog.querySelector('[aria-live]')?.textContent).toBe('Saved')
  // Sent, then closed at once: the message must not go with the dialog.
  fireEvent.click(screen.getByText('Copy'))
  dialog.remove()
  wait(100)
  expect(said()).toBe('Email copied')
})

it('gives an empty state a heading, an explanation and a way out', () => {
  render(
    <EmptyState title="No open invitations" action={<button>Invite people</button>}>
      People you invite appear here until they accept.
    </EmptyState>,
  )
  expect(screen.getByRole('heading', { level: 2, name: 'No open invitations' })).toBeTruthy()
  expect(screen.getByText(/until they accept/).tagName).toBe('P')
  expect(screen.getByRole('button', { name: 'Invite people' })).toBeTruthy()
})

it('offers an action for longer, and as long as it has focus', () => {
  const from = screen.getByText('Dismiss')
  from.focus()
  fireEvent.click(from)
  wait(8000)
  expect(said()).toBe('Dismissed. Undo is available.')
  act(() => screen.getByText('Undo').focus())
  wait(30_000)
  fireEvent.click(screen.getByText('Undo'))
  expect(undo).toHaveBeenCalledOnce()
  expect(shown()).toBeUndefined()
  expect(document.activeElement).toBe(from)
})
