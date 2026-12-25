// @vitest-environment jsdom
import '../../test/dom'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { Tree, type TreeNode } from './Tree'

const NODES: TreeNode[] = [
  {
    id: 'eng',
    label: 'Engineering',
    children: [
      { id: 'plat', label: 'Platform', children: [{ id: 'sre', label: 'Reliability' }] },
      { id: 'web', label: 'Web' },
    ],
  },
  { id: 'sales', label: 'Sales', detail: '6 people' },
]
type Props = Partial<React.ComponentProps<typeof Tree>>
const tree = (props: Props = {}) => <Tree label="Departments" nodes={NODES} {...props} />
const item = (name: string) => screen.getByRole('treeitem', { name: new RegExp(`^${name}`) })
const shown = () => screen.getAllByRole('treeitem').map((el) => el.dataset.id)
const at = () => (document.activeElement as HTMLElement).dataset.id

it('says how deep each item is and what is open, starting expanded', () => {
  render(tree())
  expect(screen.getByRole('tree', { name: 'Departments' })).toBeTruthy()
  expect(shown()).toEqual(['eng', 'plat', 'sre', 'web', 'sales'])
  const attrs = (name: string) =>
    ['aria-level', 'aria-posinset', 'aria-setsize', 'aria-expanded'].map((a) => item(name).getAttribute(a))
  expect(attrs('Engineering')).toEqual(['1', '1', '2', 'true'])
  expect(attrs('Reliability')).toEqual(['3', '1', '1', null])
  expect(attrs('Web')).toEqual(['2', '2', '2', null])
})

it('moves, opens and closes branches with the arrows', async () => {
  render(tree())
  await userEvent.tab()
  expect(at()).toBe('eng')
  await userEvent.keyboard('{ArrowRight}{ArrowDown}')
  expect(at()).toBe('sre')
  await userEvent.keyboard('{ArrowRight}')
  expect(at()).toBe('sre')
  await userEvent.keyboard('{ArrowLeft}')
  expect(at()).toBe('plat')
  await userEvent.keyboard('{ArrowLeft}')
  expect(shown()).toEqual(['eng', 'plat', 'web', 'sales'])
  await userEvent.keyboard('{ArrowDown}')
  expect(at()).toBe('web')
  await userEvent.keyboard('{ArrowUp}{ArrowRight}')
  expect(at()).toBe('plat')
  expect(shown()).toContain('sre')
  await userEvent.keyboard('{End}')
  expect(at()).toBe('sales')
  await userEvent.keyboard('{Home}')
  expect(at()).toBe('eng')
})

it('leaves letter keys to the page shortcuts', async () => {
  const keys: boolean[] = []
  const listen = (e: KeyboardEvent) => keys.push(e.defaultPrevented)
  document.addEventListener('keydown', listen)
  render(tree())
  item('Engineering').focus()
  await userEvent.keyboard('e')
  document.removeEventListener('keydown', listen)
  expect(keys).toEqual([false])
  expect(at()).toBe('eng')
})

it('opens with Enter or a click; the arrow only folds', async () => {
  const into = vi.fn()
  function Page() {
    const [openId, setOpen] = useState<string | null>(null)
    return tree({ openId, onOpen: setOpen, onEnterOpen: into })
  }
  render(<Page />)
  await userEvent.tab()
  await userEvent.keyboard('{ArrowDown}{Enter}')
  expect(item('Platform').getAttribute('aria-selected')).toBe('true')
  await userEvent.keyboard('{Enter}')
  expect(into).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByText('Sales'))
  expect(item('Sales').getAttribute('aria-selected')).toBe('true')
  await userEvent.click(item('Platform').querySelector('.ui-tree-toggle')!)
  expect(item('Platform').getAttribute('aria-expanded')).toBe('false')
  expect(item('Sales').getAttribute('aria-selected')).toBe('true')
})

it('keeps focus in the tree when a branch folds over it', async () => {
  render(tree())
  item('Reliability').focus()
  await userEvent.click(item('Engineering').querySelector('.ui-tree-toggle')!)
  expect(at()).toBe('eng')
})

it('unfolds to an item that is opened from elsewhere', async () => {
  const { rerender } = render(tree({ onOpen: () => {} }))
  await userEvent.tab()
  await userEvent.keyboard('{ArrowLeft}')
  expect(shown()).toEqual(['eng', 'sales'])
  rerender(tree({ onOpen: () => {}, openId: 'sre' }))
  expect(shown()).toContain('sre')
  expect(item('Reliability').tabIndex).toBe(0)
})
