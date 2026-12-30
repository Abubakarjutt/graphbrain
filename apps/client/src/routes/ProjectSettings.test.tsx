// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setOnline, toast } from '../../test/app'
import { projectApp, statuses, task, type Row } from '../../test/projectApp'

const manager = { manages: 1, on: 'manager' } as const
const LAST = 'A project needs at least one manager. Make somebody else a manager first.'
const label = (id: string, name: string): Row => [
  'project_labels',
  { id, org_id: 'o1', project_id: 'web', name, colour: 'brick' },
]
async function settings(options: Parameters<typeof projectApp>[1] = manager, path = '/p/WEB/settings') {
  const app = await projectApp(path, options)
  await screen.findByRole('heading', { level: 1, name: 'Project settings' })
  await screen.findByRole('heading', { name: 'People' })
  return app
}
const section = (name: string) => within(screen.getByRole('region', { name }))
const reason = (el: HTMLElement) =>
  el
    .getAttribute('aria-describedby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')

it('is for managers, and says who they are', async () => {
  const { user, at } = await projectApp('/p/WEB/settings')
  expect(await screen.findByRole('heading', { name: 'Only a project manager can open this' })).toBeTruthy()
  expect(screen.getByText(/Mia Stone manages this project/)).toBeTruthy()
  await user.click(screen.getByRole('link', { name: 'Back to Website' }))
  expect(at.path).toBe('/c/halden-works/p/WEB')
})

it('tells a manager without the permission what happened', async () => {
  await projectApp('/p/WEB/settings', { on: 'manager', manages: 0 })
  expect(await screen.findByText(/no longer have the permission to manage projects/)).toBeTruthy()
})

describe('details', () => {
  it('saves name, key and colour, and the address follows the key', async () => {
    const { user, at, stored } = await settings()
    const details = section('Details')
    expect(details.queryByRole('button', { name: 'Cancel' })).toBeNull()
    await user.clear(details.getByLabelText('Name'))
    await user.type(details.getByLabelText('Name'), 'Site')
    await user.clear(details.getByLabelText('Key'))
    await user.type(details.getByLabelText('Key'), 'site')
    await user.click(details.getByRole('radio', { name: 'Teal' }))
    await user.click(details.getByRole('button', { name: 'Save' }))
    await toast('Saved')
    await stored("select name, key, colour from projects where id = 'web'", [{ name: 'Site', key: 'SITE', colour: 'teal' }])
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/SITE/settings'))
  })

  it('says what is wrong, next to it, and saves the rest', async () => {
    const { user, stored } = await settings()
    const details = section('Details')
    await user.clear(details.getByLabelText('Name'))
    await user.type(details.getByLabelText('Name'), 'Site')
    await user.clear(details.getByLabelText('Key'))
    await user.type(details.getByLabelText('Key'), 'old{Enter}')
    expect((await details.findByRole('alert')).textContent).toContain('OLD is the key of Old shop')
    await stored("select name, key from projects where id = 'web'", [{ name: 'Site', key: 'WEB' }])
  })
})

describe('people', () => {
  it('adds somebody, who can then be a manager only with the permission', async () => {
    const { user, stored } = await settings()
    const people = section('People')
    const add = people.getByLabelText('Add a person')
    expect(within(add).queryByRole('option', { name: /Bob Ray/ })).toBeNull()
    expect(within(add).queryByRole('option', { name: /Lee Gone/ })).toBeNull()
    await user.selectOptions(add, 'Eve Hart')
    await toast('Eve Hart added')
    await stored("select role from project_members where membership_id = 'eve'", [{ role: 'member' }])
    await user.click(await people.findByRole('button', { name: 'Role of Eve Hart: Member' }))
    const choice = screen.getByRole('menuitemradio', { name: /Manager/ })
    expect(choice.textContent).toContain('Needs the permission')
    await user.click(choice)
    await stored("select role from project_members where membership_id = 'eve'", [{ role: 'member' }])
  })

  it('never offers a guest as manager', async () => {
    const { user } = await settings()
    await user.click(section('People').getByRole('button', { name: 'Role of Gus Vale: Member' }))
    expect(screen.getByRole('menuitemradio', { name: /Manager/ }).textContent).toContain("Guests can't")
  })

  it('makes a manager a member, unless they are the only one', async () => {
    const { user, stored } = await settings()
    const people = section('People')
    await user.click(people.getByRole('button', { name: 'Role of Mia Stone: Manager' }))
    await user.click(screen.getByRole('menuitemradio', { name: /Member/ }))
    await stored("select role from project_members where id = 'web-boss'", [{ role: 'member' }])
    const only = 'A project needs at least one manager. Make somebody else a manager first.'
    await waitFor(() => expect(reason(people.getByRole('button', { name: 'Remove Ann Lee' }))).toContain(only))
    await user.click(people.getByRole('button', { name: 'Role of Ann Lee: Manager' }))
    await user.click(screen.getByRole('menuitemradio', { name: /Member/ }))
    await stored("select role from project_members where id = 'web-me-o1'", [{ role: 'manager' }])
  })

  it('removes somebody after saying what happens to their tasks', async () => {
    const { user, stored } = await settings({
      ...manager,
      more: [
        task('t1', 'One', { assignee_membership_id: 'bob' }),
        task('t2', 'Two', { assignee_membership_id: 'bob', status_id: 'web-done' }),
      ],
    })
    await user.click(section('People').getByRole('button', { name: 'Remove Bob Ray' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Remove Bob Ray?' }))
    expect(dialog.getByText(/1 unfinished task becomes unassigned/)).toBeTruthy()
    await user.click(dialog.getByRole('button', { name: 'Remove' }))
    await toast('Bob Ray removed')
    await stored("select id from project_members where membership_id = 'bob' and project_id = 'web'", [])
    await waitFor(() => expect(document.activeElement).toBe(section('People').getByLabelText('Add a person')))
  })

  it('leads out of the project when a manager removes themselves', async () => {
    const { user, at } = await settings()
    await user.click(section('People').getByRole('button', { name: 'Remove Ann Lee' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Leave Website?' }))
    await user.click(dialog.getByRole('button', { name: 'Leave' }))
    await waitFor(() => expect(at.path).toBe('/c/halden-works/projects'))
  })

  it('says that nobody manages it', async () => {
    const { sync } = await settings({ role: 'admin', on: null })
    await sync("update memberships set can_manage_projects = 0 where id = 'boss'")
    expect(await section('People').findByText(/Nobody manages this project/)).toBeTruthy()
    expect(section('People').getByText(/lost the permission/)).toBeTruthy()
  })

  it('keeps the only manager who still manages', async () => {
    const { user, sync } = await settings()
    await sync("update project_members set role = 'member' where id = 'web-boss'")
    const people = section('People')
    await waitFor(() =>
      expect(reason(people.getByRole('button', { name: 'Remove Ann Lee' }))).toContain(LAST),
    )
    await user.click(people.getByRole('button', { name: 'Role of Ann Lee: Manager' }))
    expect(reason(screen.getByRole('menuitemradio', { name: /Member/ }))).toContain(LAST)
  })

  it('keeps the only manager even once they have lost the permission', async () => {
    const { user, sync } = await settings({ role: 'admin', on: null })
    await sync("update memberships set can_manage_projects = 0 where id = 'boss'")
    const people = section('People')
    expect(await people.findByText(/lost the permission/)).toBeTruthy()
    await waitFor(() =>
      expect(reason(people.getByRole('button', { name: 'Remove Mia Stone' }))).toContain(LAST),
    )
    await user.click(people.getByRole('button', { name: 'Role of Mia Stone: Manager' }))
    expect(reason(screen.getByRole('menuitemradio', { name: /Member/ }))).toContain(LAST)
  })

  it('lets a manager among others be removed and demoted', async () => {
    const { user } = await settings()
    const people = section('People')
    expect(people.getByRole('button', { name: 'Remove Mia Stone' }).getAttribute('aria-disabled')).toBeNull()
    await user.click(people.getByRole('button', { name: 'Role of Mia Stone: Manager' }))
    expect(screen.getByRole('menuitemradio', { name: /Member/ }).getAttribute('aria-disabled')).toBeNull()
  })

  it('lets a plain member be removed', async () => {
    await settings()
    expect(section('People').getByRole('button', { name: 'Remove Bob Ray' }).getAttribute('aria-disabled')).toBeNull()
  })
})

describe('statuses', () => {
  const names = () =>
    section('Statuses')
      .getAllByRole('textbox', { name: /^Name of / })
      .map((field) => (field as HTMLInputElement).value)

  it('renames in place: Enter saves, Escape takes it back', async () => {
    const { user, stored } = await settings()
    const field = section('Statuses').getByRole('textbox', { name: 'Name of To do' })
    await user.clear(field)
    await user.type(field, 'Later{Escape}')
    expect((field as HTMLInputElement).value).toBe('To do')
    await user.clear(field)
    await user.type(field, 'Next up{Enter}')
    await stored("select name from project_statuses where id = 'web-todo'", [{ name: 'Next up' }])
    await user.clear(field)
    await user.tab()
    await waitFor(() => expect(field.getAttribute('aria-invalid')).toBe('true'))
    await stored("select name from project_statuses where id = 'web-todo'", [{ name: 'Next up' }])
  })

  it('moves one, and the button keeps focus', async () => {
    const { user } = await settings()
    const up = section('Statuses').getByRole('button', { name: 'Move Done up' })
    await user.click(up)
    await waitFor(() => expect(names()).toEqual(['To do', 'Done', 'In progress']))
    expect(document.activeElement).toBe(section('Statuses').getByRole('button', { name: 'Move Done up' }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(names()).toEqual(['Done', 'To do', 'In progress']))
    expect(reason(section('Statuses').getByRole('button', { name: 'Move Done up' }))).toContain('first')
  })

  it('keeps the first and the last in place', async () => {
    await settings()
    const all = section('Statuses')
    const up = all.getByRole('button', { name: 'Move To do up' })
    expect(up.getAttribute('aria-disabled')).toBe('true')
    expect(reason(up)).toContain('It is the first one.')
    const down = all.getByRole('button', { name: 'Move Done down' })
    expect(down.getAttribute('aria-disabled')).toBe('true')
    expect(reason(down)).toContain('It is the last one.')
  })

  it('adds one before the finished ones', async () => {
    const { user } = await settings()
    await user.type(section('Statuses').getByLabelText('New status'), 'Testing{Enter}')
    await waitFor(() => expect(names()).toEqual(['To do', 'In progress', 'Testing', 'Done']))
    expect(section('Statuses').getByLabelText<HTMLInputElement>('New status').value).toBe('')
  })

  it('changes the colour and the kind, but keeps a first and a finished kind', async () => {
    const { user, stored } = await settings()
    const all = section('Statuses')
    await user.click(all.getByRole('button', { name: 'Colour of To do: Stone' }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Sky' }))
    await stored("select colour from project_statuses where id = 'web-todo'", [{ colour: 'sky' }])
    await user.selectOptions(all.getByLabelText('Kind of Done'), 'In progress')
    expect((await all.findByRole('alert')).textContent).toContain('needs a status for finished work')
    await waitFor(() => expect(all.getByLabelText<HTMLSelectElement>('Kind of Done').value).toBe('finished'))
  })

  it('asks where the tasks go before it deletes one', async () => {
    const { user, stored } = await settings({ ...manager, more: [task('t1', 'One', { status_id: 'web-doing' })] })
    const all = section('Statuses')
    expect(reason(all.getByRole('button', { name: 'Delete To do' }))).toContain('needs a status for work that is not started')
    await user.click(all.getByRole('button', { name: 'Delete In progress' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete In progress?' }))
    await user.selectOptions(dialog.getByLabelText('Move 1 task to'), 'Done')
    await user.click(dialog.getByRole('button', { name: 'Delete status' }))
    await toast('In progress deleted')
    await stored('select status_id from tasks', [{ status_id: 'web-done' }])
    await waitFor(() => expect(names()).toEqual(['To do', 'Done']))
  })
})

describe('labels', () => {
  it('adds, renames and deletes them', async () => {
    const { user, stored } = await settings({
      ...manager,
      more: [label('bug', 'Bug'), task('t1', 'One'), ['task_labels', { id: 'l1', org_id: 'o1', project_id: 'web', task_id: 't1', label_id: 'bug' }]],
    })
    const all = section('Labels')
    await user.type(all.getByLabelText('New label'), 'Design{Enter}')
    await stored('select name from project_labels order by name', [{ name: 'Bug' }, { name: 'Design' }])
    await user.click(await all.findByRole('button', { name: 'Delete Bug' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete Bug?' }))
    expect(dialog.getByText(/1 task loses it/)).toBeTruthy()
    await user.click(dialog.getByRole('button', { name: 'Delete label' }))
    await stored('select name from project_labels', [{ name: 'Design' }])
  })

  it('explains what they are for when there are none', async () => {
    await settings()
    expect(section('Labels').getByText(/No labels yet/)).toBeTruthy()
  })
})

describe('archiving and deleting', () => {
  it('archives after asking, and restores', async () => {
    const { user, stored } = await settings()
    await user.click(screen.getByRole('button', { name: 'Archive project' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Archive Website?' })).getByRole('button', { name: 'Archive' }))
    await toast('Website archived')
    expect(await screen.findByText(/This project is archived/)).toBeTruthy()
    expect(within(screen.getByRole('navigation', { name: 'Main' })).queryByRole('link', { name: 'Website' })).toBeNull()
    // Nothing in it can be changed until then.
    expect(screen.queryByLabelText('New status')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove Bob Ray' })).toBeNull()
    await user.click(screen.getAllByRole('button', { name: 'Restore project' })[0]!)
    await toast('Website restored')
    await stored("select archived_at from projects where id = 'web'", [{ archived_at: null }])
  })

  it('lets only admins delete for good', async () => {
    await settings()
    expect(reason(screen.getByRole('button', { name: 'Delete project' }))).toContain('Only an admin')
  })

  it('needs a connection, and the name typed', async () => {
    const { user, backend, at } = await settings({ role: 'admin', on: 'manager', more: [task('t1', 'One')] })
    act(() => setOnline(false))
    expect(reason(screen.getByRole('button', { name: 'Delete project' }))).toContain('needs a connection')
    act(() => setOnline(true))
    await user.click(screen.getByRole('button', { name: 'Delete project' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete Website for good?' }))
    expect(dialog.getByText(/1 task/)).toBeTruthy()
    const field = dialog.getByRole('textbox')
    await user.type(field, 'Web{Enter}')
    expect(backend.requests).toEqual([])
    backend.api = () => ({ status: 503, body: { code: 'down', message: 'Try again later.' } })
    await user.type(field, 'site{Enter}')
    expect(await dialog.findByText('Try again later.')).toBeTruthy()
    backend.api = () => ({ status: 204 })
    await user.click(dialog.getByRole('button', { name: 'Delete for good' }))
    await waitFor(() => expect(at.path).toBe('/c/halden-works/projects'))
    expect(backend.requests.at(-1)).toMatchObject({
      method: 'DELETE',
      path: '/orgs/o1/projects/web',
      body: { confirmName: 'Website' },
    })
  })
})

it('is for its managers only when it is archived too', async () => {
  await projectApp('/p/OLD/settings', { manages: 1, more: statuses('old') })
  expect(await screen.findByRole('heading', { name: 'Only a project manager can open this' })).toBeTruthy()
})
