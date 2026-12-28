// @vitest-environment jsdom
import '../test/dom'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useMemo, useRef, useState } from 'react'
import { expect, it } from 'vitest'
import { useRovingItems } from './index'

/** Two columns, and a button that takes one to the other. */
function Columns() {
  const [right, setRight] = useState(['c'])
  const left = ['a', 'b'].filter((id) => !right.includes(id))
  const ids = useMemo(() => [...['a', 'b'].filter((id) => !right.includes(id)), ...right], [right])
  const box = useRef<HTMLDivElement>(null)
  const { current, handleKey, props, watcher } = useRovingItems<HTMLDivElement>(ids, {}, box, box)
  const column = (name: string, items: string[]) => (
    <ul aria-label={name}>
      {items.map((id) => (
        <li key={id}>
          <a href="#x" data-id={id} tabIndex={id === current ? 0 : -1} onKeyDown={(e) => e.key === 'm' && setRight(['c', id])}>
            {id}
          </a>
          <button tabIndex={-1}>more {id}</button>
        </li>
      ))}
    </ul>
  )
  return (
    <div ref={box} {...props} onKeyDown={(e) => void handleKey(e)}>
      {watcher}
      {column('left', left)}
      {column('right', right)}
    </div>
  )
}
const focused = () => document.activeElement?.textContent

it('moves through items that are in several lists, and not from a button in one', async () => {
  const user = userEvent.setup()
  render(<Columns />)
  await user.tab()
  await user.keyboard('{ArrowDown}{ArrowDown}')
  expect(focused()).toBe('c')
  await user.click(screen.getByRole('button', { name: 'more a' }))
  await user.keyboard('{ArrowDown}')
  expect(focused()).toBe('more a')
})

it('keeps focus on an item that goes to another list', async () => {
  const user = userEvent.setup()
  render(<Columns />)
  await user.tab()
  await user.keyboard('m')
  expect(screen.getByRole('list', { name: 'right' }).contains(document.activeElement)).toBe(true)
  expect(focused()).toBe('a')
})
