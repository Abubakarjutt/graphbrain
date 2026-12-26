// @vitest-environment jsdom
import '../test/dom'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useRef, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { Input } from './Field'

function Page({ onSubmit = () => {}, busy = false }: { onSubmit?: () => void; busy?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button onClick={() => setOpen(true)}>Invite</Button>
      <Dialog
        open={open}
        title="Invite people"
        onClose={() => setOpen(false)}
        onSubmit={onSubmit}
        footer={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" busy={busy}>
              Send
            </Button>
          </>
        }
      >
        <Input label="Email" />
      </Dialog>
    </>
  )
}
const button = (name: string) => screen.getByRole('button', { name })

it('is named by its title and starts at its first field', async () => {
  render(<Page />)
  await userEvent.click(button('Invite'))
  expect(screen.getByRole('dialog', { name: 'Invite people' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByLabelText('Email'))
})

it('keeps Tab inside, in both directions', async () => {
  render(<Page />)
  await userEvent.click(button('Invite'))
  await userEvent.tab()
  await userEvent.tab()
  expect(document.activeElement).toBe(button('Send'))
  await userEvent.tab()
  expect(document.activeElement).toBe(button('Close'))
  await userEvent.tab({ shift: true })
  expect(document.activeElement).toBe(button('Send'))
})

it('closes on Escape and gives focus back', async () => {
  render(<Page />)
  await userEvent.click(button('Invite'))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(button('Invite'))
})

it('sends focus where the caller says when the opener is gone', async () => {
  function Gone() {
    const [open, setOpen] = useState(true)
    const row = useRef<HTMLButtonElement>(null)
    return (
      <>
        <button ref={row}>Next row</button>
        <Dialog open={open} title="Revoke?" onClose={() => setOpen(false)} returnFocus={() => row.current?.focus()} />
      </>
    )
  }
  render(<Gone />)
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(screen.getByText('Next row'))
})

it('goes back to the opener while it is there, whatever returnFocus says', async () => {
  const elsewhere = vi.fn()
  function Cancelled() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button onClick={() => setOpen(true)}>Revoke</button>
        <Dialog open={open} title="Revoke?" onClose={() => setOpen(false)} returnFocus={elsewhere} />
      </>
    )
  }
  render(<Cancelled />)
  await userEvent.click(button('Revoke'))
  await userEvent.keyboard('{Escape}')
  expect(document.activeElement).toBe(button('Revoke'))
  expect(elsewhere).not.toHaveBeenCalled()
})

it('ignores a held Escape', async () => {
  render(<Page />)
  await userEvent.click(button('Invite'))
  expect(fireEvent.keyDown(screen.getByLabelText('Email'), { key: 'Escape', repeat: true })).toBe(false)
  expect(screen.queryByRole('dialog')).toBeTruthy()
})

it('closes only a visible tip on the first Escape', async () => {
  render(<Page />)
  await userEvent.click(button('Invite'))
  await userEvent.tab({ shift: true })
  expect(screen.getByRole('tooltip').textContent).toBe('Close (Esc)')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('tooltip')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('closes when the page behind it is pressed, not when its own content is', async () => {
  render(<Page />)
  await userEvent.click(button('Invite'))
  const dialog = screen.getByRole('dialog')
  dialog.getBoundingClientRect = () => new DOMRect(100, 100, 200, 200)
  fireEvent.mouseDown(screen.getByLabelText('Email'), { clientX: 0, clientY: 0 })
  fireEvent.mouseDown(dialog, { clientX: 150, clientY: 150 })
  expect(screen.queryByRole('dialog')).toBeTruthy()
  fireEvent.mouseDown(dialog, { clientX: 10, clientY: 10 })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('submits with Enter and with Cmd-Enter, but not while busy', async () => {
  const submit = vi.fn()
  const { rerender } = render(<Page onSubmit={submit} />)
  await userEvent.click(button('Invite'))
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  expect(submit).toHaveBeenCalledTimes(2)
  rerender(<Page onSubmit={submit} busy />)
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  expect(submit).toHaveBeenCalledTimes(2)
})

it('stays open in StrictMode, and follows the browser if it closes the dialog itself', async () => {
  render(
    <StrictMode>
      <Page />
    </StrictMode>,
  )
  await userEvent.click(button('Invite'))
  await act(async () => {})
  const dialog = screen.getByRole<HTMLDialogElement>('dialog')
  await act(async () => dialog.close())
  expect(screen.queryByRole('dialog')).toBeNull()
})
