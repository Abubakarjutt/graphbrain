// @vitest-environment jsdom
import '../../test/dom'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { SidePanel, type SidePanelHandle } from './SidePanel'

function Page({ onEscape, onStep = () => {} }: { onEscape?: () => void; onStep?: (by: 1 | -1) => void }) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const panel = useRef<SidePanelHandle>(null)
  return (
    <>
      <button onClick={() => (open ? panel.current?.focusHeading() : setOpen(true))}>Sara</button>
      {open && (
        <SidePanel
          ref={panel}
          label="Person details"
          title="Sara Khan"
          position="2 of 9"
          onStep={onStep}
          stepLabels={['Previous person', 'Next person']}
          onClose={() => setOpen(false)}
          onEscape={onEscape}
          footer={<Button onClick={() => setAsking(true)}>Deactivate</Button>}
        >
          <Dialog open={asking} title="Deactivate?" onClose={() => setAsking(false)} />
        </SidePanel>
      )}
    </>
  )
}
const button = (name: string) => screen.getByRole('button', { name })
const panel = () => screen.queryByRole('complementary', { name: 'Person details' })

it('opens beside the page without taking focus, and says so', async () => {
  render(<Page />)
  await userEvent.click(button('Sara'))
  expect(panel()).toBeTruthy()
  expect(document.activeElement).toBe(button('Sara'))
  await waitFor(() => expect(document.querySelector('[aria-live]')?.textContent).toBe('Sara Khan. Details open.'))
  await userEvent.click(button('Sara'))
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Sara Khan' }))
})

it('closes with Escape from outside, and from inside gives focus back', async () => {
  render(<Page />)
  await userEvent.click(button('Sara'))
  await userEvent.keyboard('{Escape}')
  expect(panel()).toBeNull()
  await userEvent.click(button('Sara'))
  await userEvent.click(button('Close panel'))
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(button('Sara'))
})

it('leaves Escape to a dialog on top of it', async () => {
  render(<Page />)
  await userEvent.click(button('Sara'))
  await userEvent.click(button('Deactivate'))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(panel()).toBeTruthy()
})

it('can use Escape for something else first', async () => {
  const cancel = vi.fn()
  render(<Page onEscape={cancel} />)
  await userEvent.click(button('Sara'))
  await userEvent.keyboard('{Escape}')
  expect(cancel).toHaveBeenCalledOnce()
  expect(panel()).toBeTruthy()
})

it('steps to the previous and next item with buttons', async () => {
  const step = vi.fn()
  render(<Page onStep={step} />)
  await userEvent.click(button('Sara'))
  await userEvent.click(button('Next person'))
  await userEvent.click(button('Previous person'))
  expect(step.mock.calls.flat()).toEqual([1, -1])
  expect(screen.getByText('2 of 9')).toBeTruthy()
})
