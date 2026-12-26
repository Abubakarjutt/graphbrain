// @vitest-environment jsdom
import '../test/dom'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { Input, Select, TextArea } from './Field'

const description = (el: HTMLElement) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join('|')

it.each([
  ['Input', <Input key="i" label="Name" help="As people know you." error="Enter your name." />],
  ['TextArea', <TextArea key="t" label="Name" help="As people know you." error="Enter your name." />],
  ['Select', <Select key="s" label="Name" help="As people know you." error="Enter your name." />],
])('%s ties its label, help and error together', (_, field) => {
  render(field)
  const control = screen.getByLabelText('Name')
  expect(control.getAttribute('aria-invalid')).toBe('true')
  expect(description(control)).toBe('As people know you.|Enter your name.')
  expect(screen.getByRole('alert').textContent).toBe('Enter your name.')
})

it('is not invalid and describes nothing without help or an error', () => {
  render(<Input label="Name" />)
  const control = screen.getByLabelText('Name')
  expect(control.hasAttribute('aria-invalid')).toBe(false)
  expect(control.hasAttribute('aria-describedby')).toBe(false)
})

it('keeps a description the caller adds', () => {
  render(
    <>
      <p id="rule">Admins only.</p>
      <Input label="Name" help="Help." aria-describedby="rule" />
    </>,
  )
  expect(description(screen.getByLabelText('Name'))).toBe('Admins only.|Help.')
})

it('passes through what the browser needs, and the ref', async () => {
  const ref = { current: null as HTMLInputElement | null }
  const change = vi.fn()
  render(<Input ref={ref} label="Email" type="email" autoComplete="email" onChange={change} />)
  await userEvent.click(screen.getByText('Email'))
  expect(document.activeElement).toBe(ref.current)
  expect(ref.current?.type).toBe('email')
  expect(ref.current?.autocomplete).toBe('email')
  await userEvent.keyboard('a')
  expect(change).toHaveBeenCalledOnce()
})

it('is a native select', async () => {
  render(
    <Select label="Role" defaultValue="member">
      <option value="member">Member</option>
      <option value="hr">HR</option>
    </Select>,
  )
  const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Role' })
  await userEvent.selectOptions(select, 'HR')
  expect(select.value).toBe('hr')
})
