// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { toast } from '../../test/app'
import { projectApp, statuses, task } from '../../test/projectApp'

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
const [together, earlier] = [ago(8), ago(20)]
const more = [
  task('t1', 'Redraw the map', { number: 12, deleted_at: together }),
  task('t2', 'Coastline', { number: 13, parent_id: 't1', deleted_at: together }),
  task('t3', 'Rivers', { parent_id: 't1', deleted_at: earlier }),
  task('t4', 'Still here', { number: 14 }),
]
const manager = { manages: 1, on: 'manager', more } as const
const row = (name: RegExp) => screen.findByRole('row', { name })
const reason = (el: HTMLElement) =>
  el
    .getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')

it('shows what was deleted, with how long it stays', async () => {
  await projectApp('/p/WEB/bin', manager)
  const first = await row(/^WEB-12/)
  expect(first.textContent).toMatch(/WEB-12.*with 1 subtask.*in 22 days/)
  // It comes back with its parent, so it is not listed by itself.
  expect(screen.queryByText('Coastline')).toBeNull()
  expect((await row(/Rivers/)).textContent).toMatch(/Subtask of Redraw the map.*in 10 days/)
  expect(screen.queryByText('Still here')).toBeNull()
})

it('restores a task with its subtasks, and a subtask only after its parent', async () => {
  const { user, stored } = await projectApp('/p/WEB/bin', manager)
  const rivers = within(await row(/Rivers/)).getByRole('button', { name: 'Restore Rivers' })
  expect(rivers.getAttribute('aria-disabled')).toBe('true')
  await user.click(within(await row(/^WEB-12/)).getByRole('button', { name: 'Restore Redraw the map' }))
  await toast('Redraw the map restored')
  await stored('select id from tasks where deleted_at is not null', [{ id: 't3' }])
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Restore Rivers' }).getAttribute('aria-disabled')).toBeNull(),
  )
  await user.click(screen.getByRole('button', { name: 'Restore Rivers' }))
  expect(await screen.findByRole('heading', { name: 'The bin is empty' })).toBeTruthy()
})

it('is for managers', async () => {
  await projectApp('/p/WEB/bin', { more })
  expect(await screen.findByRole('heading', { name: 'Only a project manager can open this' })).toBeTruthy()
  expect(screen.queryByText('Redraw the map')).toBeNull()
})

it('says the project is archived before restoring', async () => {
  await projectApp('/p/OLD/bin', {
    role: 'admin',
    more: [...statuses('old'), task('o1t', 'Old one', { project_id: 'old', status_id: 'old-todo', deleted_at: ago(3) })],
  })
  const restore = within(await row(/Old one/)).getByRole('button', { name: 'Restore Old one' })
  expect(restore.getAttribute('aria-disabled')).toBe('true')
  expect(reason(restore)).toContain('This project is archived. Restore it first.')
})
