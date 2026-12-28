// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import type { Outcome } from '../../data/actions'
import { AddRow, InlineName } from './Inline'

afterEach(cleanup)

/** A database that answers when it is told to. */
function slow() {
  const saved: string[] = []
  const waiting: (() => void)[] = []
  return {
    saved,
    save: (name: string) => {
      saved.push(name)
      return new Promise<Outcome>((resolve) => waiting.push(() => resolve({ ok: true, id: 'x', changed: true })))
    },
    answer: () => waiting.shift()!(),
  }
}

it('saves a name that was changed again and left while the first change was being saved', async () => {
  const user = userEvent.setup()
  const { saved, save, answer } = slow()
  render(<InlineName value="To do" label="Name" onSave={save} />)
  const field = screen.getByLabelText<HTMLInputElement>('Name')
  await user.clear(field)
  await user.type(field, 'Next{Enter}')
  await user.type(field, ' up')
  await user.tab()
  expect(saved).toEqual(['Next'])
  answer()
  await waitFor(() => expect(saved).toEqual(['Next', 'Next up']))
  answer()
  expect(field.value).toBe('Next up')
})

it('does not save what is still typed, nor lose it', async () => {
  const user = userEvent.setup()
  const { saved, save, answer } = slow()
  const { rerender } = render(<InlineName value="To do" label="Name" onSave={save} />)
  const field = screen.getByLabelText<HTMLInputElement>('Name')
  await user.type(field, ' now{Enter}')
  await user.type(field, ' or')
  answer()
  rerender(<InlineName value="To do now" label="Name" onSave={save} />)
  await waitFor(() => expect(field.value).toBe('To do now or'))
  expect(saved).toEqual(['To do now'])
})

it('keeps the next one that is typed while the last one is added', async () => {
  const user = userEvent.setup()
  const { save, answer } = slow()
  render(<AddRow label="New label" placeholder="" button="Add" onAdd={save} />)
  const field = screen.getByLabelText<HTMLInputElement>('New label')
  await user.type(field, 'Bug{Enter}')
  await user.clear(field)
  await user.type(field, 'Design')
  answer()
  await waitFor(() => expect(field.closest('form')!.dataset.unsaved).toBe('true'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(field.value).toBe('Design')
})
