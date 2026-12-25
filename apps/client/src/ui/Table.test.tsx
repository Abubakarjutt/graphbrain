// @vitest-environment jsdom
import '../../test/dom'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, useState } from 'react'
import { expect, it, vi } from 'vitest'
import { Table, type Column, type Sort, type TableHandle } from './Table'

type Person = { id: string; name: string; role: string }
const PEOPLE: Person[] = ['Ada', 'Bo', 'Cy', 'Di'].map((name) => ({ id: name.toLowerCase(), name, role: 'Member' }))
const cells = vi.fn((p: Person) => p.name)
const COLUMNS: Column<Person>[] = [
  { key: 'name', header: 'Name', sortable: true, cell: cells },
  { key: 'role', header: 'Role', cell: (p) => <button>{p.role}</button> },
]

type Props = Partial<React.ComponentProps<typeof Table<Person>>>
const table = (props: Props = {}) => (
  <Table label="People" columns={COLUMNS} rows={PEOPLE} rowKey={(p) => p.id} {...props} />
)
const row = (name: string) => screen.getByRole('row', { name: new RegExp(name) })
const focused = () => document.activeElement?.textContent

it('is a named grid with one tab stop in its rows', async () => {
  render(table({ onOpen: () => {} }))
  const grid = screen.getByRole('grid', { name: 'People' })
  expect(within(grid).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Role', 'Open'])
  expect(within(grid).getAllByRole('row').filter((r) => r.tabIndex === 0)).toEqual([row('Ada')])
})

it('moves with the arrows, Home and End, and stops at the ends', async () => {
  const move = vi.fn()
  render(table({ onMove: move }))
  row('Ada').focus()
  await userEvent.keyboard('{ArrowDown}{ArrowDown}')
  expect(document.activeElement).toBe(row('Cy'))
  expect(row('Cy').tabIndex).toBe(0)
  expect(row('Ada').tabIndex).toBe(-1)
  await userEvent.keyboard('{End}{ArrowDown}')
  expect(document.activeElement).toBe(row('Di'))
  await userEvent.keyboard('{ArrowUp}{Home}{ArrowUp}')
  expect(document.activeElement).toBe(row('Ada'))
  expect(move.mock.calls.flat()).toEqual(['bo', 'cy', 'di', 'cy', 'ada'])
})

it('opens with Enter, and Enter on the open row goes into it', async () => {
  const into = vi.fn()
  function Page() {
    const [openId, setOpen] = useState<string | null>(null)
    return table({ openId, onOpen: setOpen, onEnterOpen: into })
  }
  render(<Page />)
  row('Ada').focus()
  await userEvent.keyboard('{ArrowDown}{Enter}')
  expect(row('Bo').getAttribute('aria-selected')).toBe('true')
  expect(row('Ada').getAttribute('aria-selected')).toBe('false')
  expect(document.activeElement).toBe(row('Bo'))
  expect(into).not.toHaveBeenCalled()
  await userEvent.keyboard('{Enter}')
  expect(into).toHaveBeenCalledOnce()
})

it('opens on a click, but leaves controls inside a row alone', async () => {
  const open = vi.fn()
  render(table({ onOpen: open }))
  await userEvent.click(within(row('Bo')).getByRole('button'))
  await userEvent.keyboard('{Enter}{ArrowDown}')
  expect(open).not.toHaveBeenCalled()
  await userEvent.click(screen.getByText('Cy'))
  expect(open.mock.calls).toEqual([['cy']])
})

it('has no Open column or selection when rows do not open', () => {
  render(table())
  expect(screen.getAllByRole('columnheader')).toHaveLength(2)
  expect(row('Ada').hasAttribute('aria-selected')).toBe(false)
})

it('follows the open row when something else changes it', () => {
  const { rerender } = render(table({ onOpen: () => {}, openId: 'ada' }))
  rerender(table({ onOpen: () => {}, openId: 'cy' }))
  expect(row('Cy').tabIndex).toBe(0)
  expect(row('Ada').tabIndex).toBe(-1)
})

it('sorts by a column, then turns it round', async () => {
  const changes: Sort[] = []
  function Page() {
    const [sort, setSort] = useState<Sort>({ key: 'role', direction: 'ascending' })
    return table({
      sort,
      onSort: (next) => {
        changes.push(next)
        setSort(next)
      },
    })
  }
  render(<Page />)
  const header = screen.getByRole('columnheader', { name: 'Name' })
  expect(header.hasAttribute('aria-sort')).toBe(false)
  await userEvent.click(within(header).getByRole('button'))
  expect(header.getAttribute('aria-sort')).toBe('ascending')
  await userEvent.keyboard('{Enter}')
  expect(header.getAttribute('aria-sort')).toBe('descending')
  expect(focused()).toBe('Name')
  expect(changes).toHaveLength(2)
})

it('puts focus on the next row when the focused one disappears', () => {
  const { rerender } = render(table())
  row('Bo').focus()
  rerender(table({ rows: PEOPLE.filter((p) => p.id !== 'bo') }))
  expect(document.activeElement).toBe(row('Cy'))
})

it('does not take focus when a row disappears while focus is elsewhere', () => {
  const page = (rows: Person[]) => (
    <>
      <input />
      {table({ rows })}
    </>
  )
  const { rerender } = render(page(PEOPLE))
  row('Bo').focus()
  screen.getByRole('textbox').focus()
  rerender(page(PEOPLE.filter((p) => p.id !== 'bo')))
  expect(document.activeElement).toBe(screen.getByRole('textbox'))
  expect(row('Ada').tabIndex).toBe(0)
})

it('focuses a row on request', () => {
  const ref = createRef<TableHandle>()
  render(table({ ref }))
  act(() => ref.current?.focusRow('cy'))
  expect(document.activeElement).toBe(row('Cy'))
  act(() => row('Di').focus())
  screen.getByRole('button', { name: 'Name' }).focus()
  act(() => ref.current?.focusRow())
  expect(document.activeElement).toBe(row('Di'))
})

it('draws again only the rows that change when moving', async () => {
  render(table())
  row('Ada').focus()
  cells.mockClear()
  await userEvent.keyboard('{ArrowDown}')
  expect(cells.mock.calls.length).toBeLessThanOrEqual(2)
})
