// @vitest-environment jsdom
import '../test/dom'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { Avatar, Button, MenuItem, Popover } from './index'

const picked = vi.fn()

function Menu() {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return (
    <>
      <Button ref={anchor} aria-expanded={open} onClick={() => setOpen(!open)}>
        Company
      </Button>
      <Popover open={open} anchor={anchor} menu label="Companies" onClose={() => setOpen(false)}>
        <MenuItem checked onSelect={() => picked('halden')}>
          Halden Works
        </MenuItem>
        <MenuItem onSelect={() => picked('pelham')}>Pelham Studio</MenuItem>
        <MenuItem unavailable="You're offline." onSelect={() => picked('new')}>
          Create a company
        </MenuItem>
      </Popover>
      <Button>Elsewhere</Button>
    </>
  )
}

async function openMenu() {
  picked.mockClear()
  const user = userEvent.setup()
  render(<Menu />)
  await user.click(screen.getByRole('button', { name: 'Company' }))
  return user
}

it('moves with the arrows, and chooses with Enter', async () => {
  const user = await openMenu()
  expect(document.activeElement?.textContent).toContain('Halden Works')
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{ArrowUp}{Enter}')
  expect(picked.mock.calls).toEqual([['pelham']])
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Company' }))
})

it('closes on Escape and gives focus back, and lets nothing else see that key', async () => {
  const user = await openMenu()
  const seen = vi.fn((e: KeyboardEvent) => e.defaultPrevented)
  document.addEventListener('keydown', seen)
  await user.keyboard('{Escape}')
  document.removeEventListener('keydown', seen)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Company' }))
  expect(seen.mock.results.every((result) => result.value === true)).toBe(true)
})

it('closes when something else is pressed, or its own button again', async () => {
  const user = await openMenu()
  await user.click(screen.getByRole('button', { name: 'Elsewhere' }))
  expect(screen.queryByRole('menu')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Company' }))
  await user.click(screen.getByRole('button', { name: 'Company' }))
  expect(screen.queryByRole('menu')).toBeNull()
})

it('says why an item cannot be used, and stays open', async () => {
  const user = await openMenu()
  const item = screen.getByRole('menuitem', { name: /Create a company/ })
  await user.click(item)
  expect(picked).not.toHaveBeenCalled()
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(document.getElementById(item.getAttribute('aria-describedby')!)?.textContent).toBe("You're offline.")
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.getByRole('menuitemradio', { name: /Halden/ }).getAttribute('aria-checked')).toBe('true')
})

it.each([
  ['Amara Nwachukwu-Reyes', 'AN'],
  ['yuki', 'Y'],
  ['', ''],
])('draws the initials of "%s"', (name, initials) => {
  const { container } = render(<Avatar name={name} />)
  expect(container.textContent).toBe(initials)
  expect(container.firstElementChild!.className).toMatch(/ui-avatar-[1-4]/)
})

it('shows the photo of a person in place of their initials', () => {
  const { container } = render(<Avatar name="Ann Lee" photo="blob:1" />)
  expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:1')
  expect(container.textContent).toBe('')
})
