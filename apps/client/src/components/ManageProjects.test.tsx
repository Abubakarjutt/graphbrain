// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { setOnline } from '../../test/app'
import { projectApp } from '../../test/projectApp'

const toggle = () => screen.findByRole('switch', { name: 'Can manage projects' })

it('is switched on by an admin, on the server', async () => {
  const { user, backend, sync } = await projectApp('/people/bob', { role: 'admin' })
  expect((await toggle()).getAttribute('aria-checked')).toBe('false')
  backend.api = () => ({ status: 204 })
  await user.click(await toggle())
  await waitFor(async () => expect((await toggle()).getAttribute('aria-checked')).toBe('true'))
  expect(backend.requests).toMatchObject([
    { method: 'PATCH', path: '/orgs/o1/members/bob/manage-projects', body: { allowed: true } },
  ])
  // Sync brings it, and later a change by another admin.
  await sync("update memberships set can_manage_projects = 1, title = 'Planner' where id = 'bob'")
  await screen.findAllByText('Planner')
  expect((await toggle()).getAttribute('aria-checked')).toBe('true')
  await sync("update memberships set can_manage_projects = 0 where id = 'bob'")
  await waitFor(async () => expect((await toggle()).getAttribute('aria-checked')).toBe('false'))
})

it('goes back and says why when the server refuses', async () => {
  const { user, backend } = await projectApp('/people/bob', { role: 'admin' })
  backend.api = () => ({ status: 409, body: { code: 'x', message: 'Not now.' } })
  await user.click(await toggle())
  expect((await screen.findByText('Not now.')).closest('[role=alert]')).toBeTruthy()
  expect((await toggle()).getAttribute('aria-checked')).toBe('false')
})

it.each([
  ['gus', 'false', "Guests can't manage projects."],
  ['me-o1', 'true', 'Admins can manage every project.'],
])('explains why it cannot be changed for %s', async (id, checked, why) => {
  const { user, backend } = await projectApp(`/people/${id}`, { role: 'admin' })
  const button = await toggle()
  expect(button.getAttribute('aria-checked')).toBe(checked)
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(screen.getAllByText(why).length).toBeGreaterThan(0)
  await user.click(button)
  expect(backend.requests).toEqual([])
})

it('needs a connection', async () => {
  await projectApp('/people/bob', { role: 'admin' })
  await toggle()
  act(() => setOnline(false))
  expect((await toggle()).getAttribute('aria-disabled')).toBe('true')
})

it('is not there for others', async () => {
  await projectApp('/people/bob', { role: 'hr' })
  await screen.findByRole('complementary', { name: 'Person details' })
  expect(screen.queryByRole('switch')).toBeNull()
})
