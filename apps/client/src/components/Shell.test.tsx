// @vitest-environment jsdom
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { grant } from '../../test/backend'
import { addDepartment } from '../../test/db'
import { company, person, setOnline, setupApp } from '../../test/app'
import { syncStateStore, type SyncState } from '../data/status'

async function signedIn(role: Parameters<typeof company>[0] = 'admin') {
  const app = await setupApp()
  await app.signIn()
  await app.receive([
    ...company(role),
    person('p1', 'Sunniva Aldergate', 'Engineering Manager'),
    person('p2', 'Philippa Drăgan', 'QA Engineer'),
    person('p3', 'Barnaby Ostrowe', 'Account Executive', 'deactivated'),
  ])
  const page = app.open('/')
  await screen.findByRole('heading', { name: 'Home' })
  return { ...app, ...page }
}

describe('the sync state', () => {
  it.each<[SyncState, string, string]>([
    [{ kind: 'synced' }, 'Synced', 'Everything is synced'],
    [{ kind: 'syncing' }, 'Syncing', 'Syncing'],
    [{ kind: 'offline', pending: 0 }, 'Offline', "You're offline"],
    [{ kind: 'offline', pending: 3 }, 'Offline, 3 to upload', "You're offline"],
    [{ kind: 'attention', count: 2 }, 'Needs attention', '2 changes were not accepted'],
  ])('%o is shown as "%s", and explained', async (state, label, title) => {
    const { user } = await signedIn()
    act(() => syncStateStore.set(state))
    await user.click(await within(screen.getByRole('navigation')).findByRole('button', { name: label }))
    const details = screen.getByRole('dialog', { name: 'Sync status' })
    expect(within(details).getByRole('heading', { name: title })).toBeTruthy()
  })

  it('leads to signing in when the session ended, and keeps the data in view', async () => {
    const { session, user, at } = await signedIn()
    await session.requireSignIn('ann', await session.accessToken('ann'))
    act(() => syncStateStore.set({ kind: 'attention', count: 1 }))
    expect(await screen.findByText(/Sign in again to sync/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Needs attention' }))
    const details = screen.getByRole('dialog', { name: 'Sync status' })
    expect(within(details).queryByText(/not accepted/)).toBeNull()
    await user.click(within(details).getByRole('button', { name: 'Sign in' }))
    expect(at.path).toBe('/sign-in')
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('ann@example.com')
  })
})

describe('the first sync on a device', () => {
  it.each(['/', '/c/halden-works/people/p1'])('opens %s when the company arrives', async (path) => {
    const app = await setupApp()
    await app.signIn()
    const { at } = app.open(path)
    await screen.findByText(/Getting your data/)
    await act(async () => {
      await app.receive([...company(), person('p1', 'Sunniva Aldergate')])
      app.firstSyncDone() // before the watched queries have noticed the rows
    })
    await screen.findByRole('navigation')
    expect(at.path).toBe(path === '/' ? '/c/halden-works' : path)
  })

  it('leads to creating a company when there is none', async () => {
    const app = await setupApp()
    await app.signIn()
    app.open('/')
    await screen.findByText(/Getting your data/)
    act(() => app.firstSyncDone())
    expect(await screen.findByRole('heading', { name: 'Create your company' })).toBeTruthy()
  })

  it('says when it cannot start offline', async () => {
    const app = await setupApp()
    await app.signIn()
    setOnline(false)
    app.open('/')
    expect(await screen.findByRole('heading', { name: 'Connect once to get started' })).toBeTruthy()
  })
})

describe('the palette', () => {
  it('opens with ⌘K, finds a person by a part of the name, and Enter opens them', async () => {
    const { user, at } = await signedIn()
    await user.keyboard('{Meta>}k{/Meta}')
    const field = screen.getByRole('combobox')
    expect(document.activeElement).toBe(field)
    await user.type(field, 'alderg')
    const option = await screen.findByRole('option', { name: /Sunniva Aldergate/ })
    expect(option.getAttribute('aria-selected')).toBe('true')
    expect(field.getAttribute('aria-activedescendant')).toBe(option.id)
    await user.keyboard('{Enter}')
    expect(at.path).toBe('/c/halden-works/people/p1')
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(await screen.findByRole('heading', { name: 'Sunniva Aldergate' })).toBeTruthy()
  })

  it('ignores accents, leaves out who has left, and says when there is nothing', async () => {
    const { user } = await signedIn()
    await user.click(screen.getByRole('button', { name: /Search/ }))
    await user.keyboard('dragan')
    expect(await screen.findByRole('option', { name: /Drăgan/ })).toBeTruthy()
    await user.clear(screen.getByRole('combobox'))
    await user.keyboard('ostrowe')
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByText('Nothing found')).toBeTruthy()
  })

  it('does not show somebody of another company', async () => {
    const { receive, open } = await signedIn()
    await act(() => receive([...company('member', 'o2', 'Pelham Studio', 'pelham')]))
    cleanup()
    open('/c/pelham/people/p1')
    await screen.findByRole('row', { name: /Ann Lee/ })
    await expect(screen.findByRole('heading', { name: 'Sunniva Aldergate' }, { timeout: 300 })).rejects.toThrow()
  })

  it('moves with the arrows and runs commands', async () => {
    const { user, at } = await signedIn()
    await user.keyboard('{Control>}k{/Control}')
    await user.keyboard('go to{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
    expect(at.path).toBe('/c/halden-works/departments')
  })
})

describe('the sidebar', () => {
  it.each([
    ['admin', true],
    ['hr', false],
    ['guest', false],
  ] as const)('shows settings to an %s: %s', async (role, shown) => {
    await signedIn(role)
    expect(Boolean(screen.queryByRole('link', { name: 'Settings' }))).toBe(shown)
  })

  it('switches company, and creates one only online', async () => {
    const { user, at, receive } = await signedIn()
    await act(() => receive(company('member', 'o2', 'Pelham Studio', 'pelham')))
    await user.click(screen.getByRole('button', { name: 'Halden Works' }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'Pelham Studio' }))
    await waitFor(() => expect(at.path).toBe('/c/pelham'))
    act(() => setOnline(false))
    await user.click(screen.getByRole('button', { name: 'Pelham Studio' }))
    const create = screen.getByRole('menuitem', { name: /Create a company/ })
    expect(create.textContent).toContain('Needs a connection')
    await user.click(create)
    expect(at.path).toBe('/c/pelham')
  })

  it('leaves a company that is not on this device any more', async () => {
    const { db, at, firstSyncDone } = await signedIn()
    act(() => firstSyncDone())
    await act(() => db().execute("delete from memberships where id = 'me-o1'"))
    await waitFor(() => expect(at.path).not.toContain('halden'))
  })

  it('shows the shortcuts with ?, unless that is turned off or somebody types', async () => {
    const { user } = await signedIn()
    await user.keyboard('?')
    await user.click(screen.getByRole('checkbox', { name: /single-key/ }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await user.keyboard('?')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('home', () => {
  it('shows the profile, and what is pending', async () => {
    const { db, receive } = await signedIn()
    expect(screen.getByText('Head of People')).toBeTruthy()
    expect(screen.getByText(/Nothing is waiting/)).toBeTruthy()
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
    await act(() =>
      receive([
        ['invitations', { id: 'i1', org_id: 'o1', email: 'new@example.com', role: 'member', expires_at: inDays(2.5) }],
        ['invitations', { id: 'i2', org_id: 'o1', email: 'late@example.com', role: 'member', expires_at: inDays(-1) }],
      ]),
    )
    await act(async () => void (await addDepartment(db(), 'd1')))
    expect(await screen.findByText('new@example.com')).toBeTruthy()
    expect(screen.getByText(/3 days left/)).toBeTruthy()
    expect(screen.queryByText('late@example.com')).toBeNull()
    expect(await screen.findByText('1 change to upload')).toBeTruthy()
  })

  it('asks before signing out would lose changes', async () => {
    const { db, user, session } = await signedIn()
    await act(async () => void (await addDepartment(db(), 'd1')))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText(/1 change only exists on this device/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(session.account?.userId).toBe('ann')
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await user.click(await screen.findByRole('button', { name: 'Sign out and delete' }))
    expect(await screen.findByRole('heading', { name: 'Sign in to Graphbrain' })).toBeTruthy()
    expect(session.account).toBeNull()
  })

  it.each(['bob', 'ann'])('drops that question when another tab signs out and %s signs in', async (next) => {
    const { db, user, session, client } = await signedIn()
    await act(async () => void (await addDepartment(db(), 'd1')))
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    const confirm = await screen.findByRole('button', { name: 'Sign out and delete' })
    // As another tab does it.
    await act(async () => {
      await session.clear()
      await session.adopt(grant(next))
    })
    await waitFor(() => expect(client.state.get()).toMatchObject({ phase: 'open', userId: next }))
    await waitFor(() => expect(confirm.isConnected).toBe(false))
    expect(session.account?.userId).toBe(next)
  })
})
