// @vitest-environment jsdom
import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setOnline, toast } from '../../test/app'
import { member, project, projectApp } from '../../test/projectApp'

const side = () => within(screen.getByRole('navigation', { name: 'Main' }))
const links = () => side().getAllByRole('link').map((link) => link.textContent)
const names = () => screen.queryAllByRole('row').slice(1).map((row) => row.querySelector('b')!.textContent)

describe('the sidebar', () => {
  it('has my own projects that are not archived', async () => {
    await projectApp('', { on: 'member' })
    await waitFor(() => expect(links()).toContain('Website'))
    expect(links()).not.toContain('Old shop')
    expect(side().queryByRole('button', { name: 'New project' })).toBeNull()
  })

  it('leaves out what an admin is not on, but leads to all of them', async () => {
    const { user, at } = await projectApp('', { role: 'admin', on: null })
    expect(await side().findByText('No projects yet')).toBeTruthy()
    await user.click(side().getByRole('link', { name: 'All projects' }))
    expect(at.path).toBe('/c/halden-works/projects')
    expect(await screen.findByRole('row', { name: /Mobile app/ })).toBeTruthy()
  })

  it('leads members to all projects only when there is an archived one to find', async () => {
    const { sync } = await projectApp('')
    expect(await side().findByRole('link', { name: 'All projects' })).toBeTruthy()
    await sync("delete from projects where id = 'old'")
    await waitFor(() => expect(side().queryByRole('link', { name: 'All projects' })).toBeNull())
  })
})

describe('all projects', () => {
  it('lists them with managers, people and my part in it, and opens one', async () => {
    const { user, at } = await projectApp('/projects', { role: 'admin', on: null })
    await waitFor(() => expect(names()).toEqual(['Mobile app', 'Website']))
    expect(screen.getByRole('row', { name: /Website/ }).textContent).toMatch(/WEB.*Mia Stone.*3.*Not on it/)
    await user.click(screen.getByRole('row', { name: /Website/ }))
    expect(at.path).toBe('/c/halden-works/p/WEB')
  })

  it('keeps archived ones apart', async () => {
    const { user, at } = await projectApp('/projects')
    await waitFor(() => expect(names()).toEqual(['Website']))
    await user.click(screen.getByRole('button', { name: /^Archived/ }))
    await waitFor(() => expect(names()).toEqual(['Old shop']))
    expect(at.path).toBe('/c/halden-works/projects?show=archived')
  })

  it.each([
    ['member', 0, 'An admin has to give you the permission to manage projects first.'],
    ['guest', 0, "Guests can't create projects."],
  ] as const)('tells a %s why they cannot create one', async (role, manages, reason) => {
    const { user } = await projectApp('/projects', { role, manages })
    const button = await screen.findByRole('button', { name: 'New project' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(button.getAttribute('aria-describedby')!.split(' ').at(-1)!)!.textContent).toBe(reason)
    await user.click(button)
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull()
  })

  it('says what to do when there are none', async () => {
    const { sync } = await projectApp('/projects', { on: null })
    await sync('delete from projects')
    expect(await screen.findByRole('heading', { name: "You're not on a project yet" })).toBeTruthy()
  })
})

describe('a new project', () => {
  const open = async (options: Parameters<typeof projectApp>[1] = { manages: 1 }) => {
    const app = await projectApp('', options)
    // The control waits until the projects are read, so click it once it is usable.
    await waitFor(() =>
      expect(side().getByRole('button', { name: 'New project' }).getAttribute('aria-disabled')).toBeNull(),
    )
    await app.user.click(side().getByRole('button', { name: 'New project' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'New project' }))
    return { ...app, dialog }
  }

  it('suggests a key from the name until one is typed', async () => {
    const { user, dialog } = await open()
    const [name, key] = [dialog.getByLabelText('Name'), dialog.getByLabelText<HTMLInputElement>('Key')]
    expect(document.activeElement).toBe(name)
    expect(key.value).toBe('')
    await user.type(name, 'Warehouse move')
    expect(key.value).toBe('WM')
    expect(dialog.getByText(/WM-1/)).toBeTruthy()
    await user.clear(key)
    await user.type(key, 'ware-1')
    expect(key.value).toBe('WARE1')
    await user.type(name, ' again')
    expect(key.value).toBe('WARE1')
  })

  it('suggests one that is free, and refuses one that is taken', async () => {
    const { user, dialog, rows } = await open()
    await user.type(dialog.getByLabelText('Name'), 'Webshop')
    expect(dialog.getByLabelText<HTMLInputElement>('Key').value).toBe('WEB2')
    // Website has amber.
    expect(dialog.getByRole<HTMLInputElement>('radio', { name: 'Brick' }).checked).toBe(true)
    await user.clear(dialog.getByLabelText('Key'))
    await user.type(dialog.getByLabelText('Key'), 'web{Enter}')
    expect(await dialog.findByText(/WEB is the key of Website/)).toBeTruthy()
    expect(document.activeElement).toBe(dialog.getByLabelText('Key'))
    expect(await rows("select id from projects where name = 'Webshop'")).toEqual([])
  })

  it('says what is missing', async () => {
    const { user, dialog } = await open()
    await user.click(dialog.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(dialog.getByLabelText('Name').getAttribute('aria-invalid')).toBe('true'))
    expect(document.activeElement).toBe(dialog.getByLabelText('Name'))
  })

  it('is created offline, with its colour, and opens', async () => {
    const { user, dialog, at, stored } = await open()
    act(() => setOnline(false))
    await user.type(dialog.getByLabelText('Name'), 'Warehouse move')
    await user.click(dialog.getByRole('radio', { name: 'Plum' }))
    await user.keyboard('{Enter}')
    await toast('Saved on this device')
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/WM'))
    await stored("select key, colour from projects where name = 'Warehouse move'", [{ key: 'WM', colour: 'plum' }])
    expect(await screen.findByRole('heading', { level: 1, name: 'Warehouse move' })).toBeTruthy()
    expect(await side().findByRole('link', { name: /^Warehouse move/ })).toBeTruthy()
  })

  it('stays open under another key when the server had to change it', async () => {
    const { user, dialog, at, sync } = await open()
    await user.type(dialog.getByLabelText('Name'), 'Warehouse move{Enter}')
    await screen.findByRole('heading', { level: 1, name: 'Warehouse move' })
    await sync("update projects set key = 'WM2', created_at = '2026-12-28T10:00:00Z' where key = 'WM'")
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/WM2'))
    await toast('WM was taken, so the key of this project is now WM2')
  })

  it('can be started from the palette', async () => {
    const { user } = await projectApp('', { manages: 1 })
    // The command waits until the projects are read, so start it once it is usable.
    await waitFor(() =>
      expect(side().getByRole('button', { name: 'New project' }).getAttribute('aria-disabled')).toBeNull(),
    )
    await user.keyboard('{Meta>}k{/Meta}')
    await user.keyboard('new project{Enter}')
    expect(await screen.findByRole('dialog', { name: 'New project' })).toBeTruthy()
  })
})

describe('one project', () => {
  it('names it, its people, and offers the settings only to managers', async () => {
    const { user, at } = await projectApp('/p/WEB')
    expect(await screen.findByRole('heading', { level: 1, name: 'Website' })).toBeTruthy()
    await user.click(await screen.findByRole('button', { name: '4 people on this project' }))
    const people = within(screen.getByRole('dialog', { name: 'People on this project' }))
    expect(people.getByText('Mia Stone').parentElement!.textContent).toContain('Manager')
    expect(people.getByText('Gus Vale').parentElement!.textContent).toContain('Guest')
    expect(people.queryByRole('button', { name: 'Change people' })).toBeNull()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'More about this project' }))
    const settings = screen.getByRole('menuitem', { name: 'Project settings' })
    expect(settings.getAttribute('aria-disabled')).toBe('true')
    expect(within(screen.getByRole('menu')).getAllByText('Only a project manager can do this.').at(-1)).toBeTruthy()
    await user.click(settings)
    expect(at.path).toBe('/c/halden-works/p/WEB')
  })

  it('is found with a small key too', async () => {
    const { at } = await projectApp('/p/web')
    expect(await screen.findByRole('heading', { level: 1, name: 'Website' })).toBeTruthy()
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/WEB'))
  })

  it('says that it is not there only once everything is here', async () => {
    const { firstSyncDone } = await projectApp('/p/NOPE')
    expect(await screen.findByText('Getting this project…')).toBeTruthy()
    act(() => firstSyncDone())
    expect(await screen.findByRole('heading', { name: 'This project is not available' })).toBeTruthy()
  })

  it('leaves the screen when I am taken off it', async () => {
    const { sync, firstSyncDone } = await projectApp('/p/WEB')
    await screen.findByRole('heading', { level: 1, name: 'Website' })
    act(() => firstSyncDone())
    await sync("delete from projects where id = 'web'")
    expect(await screen.findByRole('heading', { name: 'This project is not available' })).toBeTruthy()
  })

  it('explains offline why one that was never opened is not here', async () => {
    const { bring } = await projectApp('/p/OLD')
    expect(await screen.findByText('Getting this project…')).toBeTruthy()
    act(() => setOnline(false))
    expect(await screen.findByRole('heading', { name: 'This project is not on this device' })).toBeTruthy()
    await bring(['project_statuses', { id: 's', org_id: 'o1', project_id: 'old', name: 'To do', category: 'not_started', position: 'V' }])
    expect(await screen.findByRole('heading', { level: 1, name: 'Old shop' })).toBeTruthy()
    expect(await screen.findByText(/This project is archived/)).toBeTruthy()
  })

  it('tells two projects with the same key apart', async () => {
    const { user, bring } = await projectApp('')
    await bring(project('web-2', 'Webshop', 'WEB', { created_at: null }), member('web-2', 'me-o1', 'manager'))
    await user.click(await side().findByRole('link', { name: /^Webshop/ }))
    // Its content is not here, but it is this one that is waited for.
    await waitFor(() => expect(document.title).toContain('Webshop'))
  })
})
