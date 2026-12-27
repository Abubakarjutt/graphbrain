// @vitest-environment jsdom
import '../test/dom'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { Switch } from './Switch'

const setup = (props: Partial<Parameters<typeof Switch>[0]> = {}) => {
  const onChange = vi.fn()
  render(<Switch label="Email summary" help="One email a day." checked={false} onChange={onChange} {...props} />)
  return { onChange, button: screen.getByRole('switch', { name: 'Email summary' }) }
}
const description = (el: HTMLElement) =>
  el
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)

it('says what it is and what it does, and asks for the other state', async () => {
  const { onChange, button } = setup()
  expect(button.getAttribute('aria-checked')).toBe('false')
  expect(description(button)).toContain('One email a day.')
  await userEvent.click(button)
  expect(onChange).toHaveBeenCalledWith(true)
  await userEvent.click(screen.getByText('Email summary'))
  expect(onChange).toHaveBeenCalledTimes(2)
})

it('can be reached but not changed when it is unavailable, and gives the reason', async () => {
  const { onChange, button } = setup({ checked: true, unavailable: 'Needs a connection.' })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(description(button)).toContain('Needs a connection.')
  await userEvent.click(button)
  await userEvent.click(screen.getByText('Email summary'))
  expect(onChange).not.toHaveBeenCalled()
})

it('ignores more presses while it is busy', async () => {
  const { onChange, button } = setup({ busy: true })
  await userEvent.click(button)
  expect(onChange).not.toHaveBeenCalled()
})
