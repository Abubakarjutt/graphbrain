// @vitest-environment jsdom
import type { Role } from '@graphbrain/domain'
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { company, person, setOnline, setupApp } from '../../test/app'

type Row = [string, Record<string, string | null>]
const department = (id: string, name: string, parent_id: string | null = null, more: Record<string, string> = {}): Row => [
  'departments',
  { id, org_id: 'o1', name, parent_id, ...more },
]

async function departments(role: Role = 'hr', path = '', rows: Row[] = seed) {
  const app = await setupApp()
  await app.signIn()
  await app.receive([
    ...company(role),
    person('p1', 'Sunniva Aldergate', 'Engineering Manager'),
    person('p2', 'Philippa Dunn', 'QA Engineer'),
    ...rows,
  ])
  const page = app.open(`/c/halden-works/departments${path}`)
  await screen.findByRole('heading', { name: 'Departments' })
  await waitFor(() => expect(document.querySelector('.ui-tree')).toBeTruthy())
  return { ...app, ...page }
}
const seed: Row[] = [
  department('d1', 'Engineering', null, { lead_membership_id: 'p1' }),
  department('d2', 'Quality', 'd1'),
  department('d3', 'Sales'),
  ['department_members', { id: 'l1', org_id: 'o1', department_id: 'd1', membership_id: 'p1' }],
]
const tree = () =>
  screen.queryAllByRole('treeitem').map((item) => `${item.getAttribute('aria-level')} ${item.textContent}`)
const panel = () => within(screen.getByRole('complementary', { name: 'Department details' }))
const button = (name: string) => panel().queryByRole('button', { name })

it('shows the tree with leads and how many people there are', async () => {
  await departments()
  expect(tree()).toEqual(['1 EngineeringSunniva Aldergate1 person', '2 QualityNo lead0 people', '1 SalesNo lead0 people'])
})

it('tolerates parents and leads that are archived, missing or in a loop', async () => {
  await departments('guest', '', [
    department('a', 'Archived', null, { archived_at: '2026-01-01T00:00:00Z' }),
    department('b', 'Below it', 'a'),
    department('c', 'Orphan', 'hidden', { lead_membership_id: 'hidden' }),
    department('x', 'Loop one', 'y'),
    department('y', 'Loop two', 'x'),
    department('z', 'Under the loop', 'y'),
  ])
  expect(tree().map((row) => row.replace(/No lead|0 people/g, ''))).toEqual([
    '1 Below it',
    '1 Loop one',
    '1 Loop two',
    '2 Under the loop',
    '1 OrphanNot shown to you',
  ])
})

it('names an archived parent, and says when one is not shown', async () => {
  const { user } = await departments('hr', '/b', [
    department('a', 'Old', null, { archived_at: '2026-01-01T00:00:00Z' }),
    department('b', 'Below it', 'a'),
    department('c', 'Orphan', 'hidden'),
  ])
  expect(panel().getByText('Old (archived)')).toBeTruthy()
  await user.click(screen.getByRole('treeitem', { name: /Orphan/ }))
  expect(await panel().findByText('Not shown to you')).toBeTruthy()
})

it('does not give a parent that was archived while it was chosen the name of the old one', async () => {
  const { user, db } = await departments('hr', '/d2')
  await user.click(button('Edit')!)
  const inside = panel().getByLabelText<HTMLSelectElement>('Inside')
  await user.selectOptions(inside, 'Sales')
  await act(async () => void (await db().execute("update departments set archived_at = '2026-01-01' where id = 'd3'")))
  await waitFor(() => expect(inside.selectedOptions[0]!.textContent).toBe('A department that is no longer available'))
  expect(inside.value).toBe('d3')
})

it('marks the field that is wrong in a new department', async () => {
  const deep = [2, 3, 4, 5, 6].map((n) => department(`e${n}`, `Level ${n}`, n === 2 ? 'd1' : `e${n - 1}`))
  const { user } = await departments('hr', '', [...seed, ...deep])
  await user.click(screen.getByRole('button', { name: 'New department' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'New department' }))
  await user.selectOptions(dialog.getByLabelText('Inside'), 'Level 6')
  await user.type(dialog.getByLabelText('Name'), 'Deep{Enter}')
  expect(await dialog.findByText('Departments can be at most 6 levels deep.')).toBeTruthy()
  expect(dialog.getByLabelText('Inside').getAttribute('aria-invalid')).toBe('true')
  expect(dialog.getByLabelText('Name').getAttribute('aria-invalid')).toBeNull()
  expect(document.activeElement).toBe(dialog.getByLabelText('Inside'))
})

it.each(['finance', 'member', 'guest'] as const)('a %s can only look', async (role) => {
  const { user } = await departments(role, '/d1')
  expect(screen.queryByRole('button', { name: 'New department' })).toBeNull()
  for (const name of ['Edit', 'Add inside', 'Archive', 'Remove Sunniva Aldergate']) expect(button(name)).toBeNull()
  expect(panel().queryByLabelText('Add a person')).toBeNull()
  await user.keyboard('e')
  expect(panel().queryByLabelText('Name')).toBeNull()
})

describe('offline', () => {
  it('creates, edits, and shows what is not uploaded yet', async () => {
    const { user } = await departments('hr', '/d3')
    act(() => setOnline(false))
    await user.click(button('Add inside')!)
    const dialog = within(await screen.findByRole('dialog', { name: 'New department' }))
    await user.click(dialog.getByRole('button', { name: 'Create department' }))
    expect(await dialog.findByText('Enter a name.')).toBeTruthy()
    await user.type(dialog.getByLabelText('Name'), 'Partners{Enter}')
    expect(await screen.findByText('Saved on this device')).toBeTruthy()
    expect(await panel().findByRole('heading', { name: 'Partners' })).toBeTruthy()
    expect(panel().getByText(/Changes are saved on this device/)).toBeTruthy()

    await user.keyboard('e')
    const name = panel().getByLabelText('Name')
    expect(document.activeElement).toBe(name)
    await user.type(name, ' EU')
    await user.selectOptions(panel().getByLabelText('Inside'), 'Engineering')
    await user.selectOptions(panel().getByLabelText('Lead'), 'Philippa Dunn')
    await user.click(button('Save')!)
    await waitFor(() => expect(tree()[1]).toBe('2 Partners EUNot uploaded yetPhilippa Dunn0 people'))
  })

  it('adds and removes people', async () => {
    const { user } = await departments('hr', '/d1')
    act(() => setOnline(false))
    await user.selectOptions(panel().getByLabelText('Add a person'), 'Philippa Dunn')
    await waitFor(() => expect(tree()[0]).toContain('2 people'))
    await user.click(button('Remove Sunniva Aldergate')!)
    await waitFor(() => expect(tree()[0]).toContain('1 person'))
    expect(panel().queryByRole('button', { name: 'Remove Sunniva Aldergate' })).toBeNull()
  })

  it('archives after asking, and not with departments inside', async () => {
    const { user, at } = await departments('admin', '/d1')
    act(() => setOnline(false))
    await user.click(button('Archive')!)
    expect(document.querySelector('dialog')).toBeNull()
    await user.click(screen.getByRole('treeitem', { name: /Quality/ }))
    await waitFor(() => expect(at.path).toContain('/d2'))
    await user.click(button('Archive')!)
    const dialog = within(await screen.findByRole('dialog', { name: 'Archive Quality?' }))
    await user.click(dialog.getByRole('button', { name: 'Archive' }))
    await waitFor(() => expect(tree()).toHaveLength(2))
    expect(at.path).toBe('/c/halden-works/departments')
  })
})

it('keeps what could be saved when one field is refused', async () => {
  const deep = [2, 3, 4, 5, 6].map((n) => department(`e${n}`, `Level ${n}`, n === 2 ? 'd1' : `e${n - 1}`))
  const { user, db } = await departments('hr', '/d3', [...seed, ...deep])
  await user.click(button('Edit')!)
  await user.type(panel().getByLabelText('Name'), ' EU')
  await user.selectOptions(panel().getByLabelText('Inside'), 'Level 6')
  await user.click(button('Save')!)
  expect(await panel().findByText('Departments can be at most 6 levels deep.')).toBeTruthy()
  expect(document.activeElement).toBe(panel().getByLabelText('Inside'))
  expect(await db().get("select name, parent_id from departments where id = 'd3'")).toEqual({ name: 'Sales EU', parent_id: null })
})

it('says when there are none, and offers to create one only to those who can', async () => {
  await departments('member', '', [])
  expect(screen.getByText('No departments yet')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Create the first one' })).toBeNull()
})
