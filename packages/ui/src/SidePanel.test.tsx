// @vitest-environment jsdom
import '../test/dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { Input } from './Field'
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
          <Dialog open={asking} title="Deactivate?" onClose={() => setAsking(false)} footer={<Button>Keep active</Button>} />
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

function EditPage({ onSave, onConfirm }: { onSave: () => void; onConfirm?: () => void }) {
  return (
    <SidePanel label="Person details" title="Sara Khan" onClose={() => {}} onSubmit={onSave} footer={<Button type="submit">Save</Button>}>
      <Input label="Title" />
      <Dialog open title="Move everyone?" onClose={() => {}} onSubmit={onConfirm} footer={<Button type={onConfirm ? 'submit' : 'button'}>Move</Button>}>
        <Input label="Reason" />
      </Dialog>
    </SidePanel>
  )
}

it('submits only the dialog when it is inside a panel that is a form', async () => {
  const [save, confirm] = [vi.fn(), vi.fn()]
  render(<EditPage onSave={save} onConfirm={confirm} />)
  screen.getByLabelText('Reason').focus()
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  expect(confirm).toHaveBeenCalledOnce()
  await userEvent.keyboard('{Enter}')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(save).not.toHaveBeenCalled()
  expect(document.querySelector('form form')).toBeNull()
})

it('does not submit the panel from a dialog that is not a form', async () => {
  const save = vi.fn()
  render(<EditPage onSave={save} />)
  screen.getByLabelText('Reason').focus()
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}{Enter}')
  expect(save).not.toHaveBeenCalled()
  act(() => screen.getByLabelText('Title').focus())
  await userEvent.keyboard('{Control>}{Enter}{/Control}')
  expect(save).toHaveBeenCalledOnce()
})

it('ignores a held Escape', async () => {
  const escape = vi.fn()
  render(<Page onEscape={escape} />)
  await userEvent.click(button('Sara'))
  fireEvent.keyDown(document.body, { key: 'Escape', repeat: true })
  expect(escape).not.toHaveBeenCalled()
})

it('says the new title when stepping with its buttons, not when a list has focus', async () => {
  const said = () => document.querySelector('[aria-live]')?.textContent
  const page = (title: string) => (
    <>
      <div role="grid" tabIndex={0} />
      <SidePanel label="Person details" title={title} onClose={() => {}} onStep={() => {}} />
    </>
  )
  const { rerender } = render(page('Ann'))
  await waitFor(() => expect(said()).toBe('Ann. Details open.'))
  act(() => button('Next').focus())
  rerender(page('Bo'))
  await waitFor(() => expect(said()).toBe('Bo. Details open.'))
  act(() => screen.getByRole('grid').focus())
  rerender(page('Cy'))
  await new Promise((done) => setTimeout(done, 60))
  expect(said()).toBe('Bo. Details open.')
})

it('takes a head of its own, more buttons, and gives focus to what the head marks', async () => {
  const handle = { current: null as SidePanelHandle | null }
  render(
    <SidePanel
      ref={handle}
      label="Task"
      title="WEB-12, Ship it"
      className="task-panel"
      heading={<input data-heading aria-label="Title" />}
      actions={<Button>Copy link</Button>}
      onClose={() => {}}
    />,
  )
  const aside = screen.getByRole('complementary', { name: 'Task' })
  expect(aside.classList.contains('task-panel')).toBe(true)
  expect(screen.queryByRole('heading')).toBeNull()
  const close = button('Close panel')
  expect(button('Copy link').compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  act(() => handle.current!.focusHeading())
  expect(document.activeElement).toBe(screen.getByLabelText('Title'))
  await waitFor(() => expect(document.querySelector('[aria-live]')?.textContent).toBe('WEB-12, Ship it. Details open.'))
})
