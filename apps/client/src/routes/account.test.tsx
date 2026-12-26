// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { grant } from '../../test/backend'
import { addDepartment, queued } from '../../test/db'
import { company, setOnline, setupApp } from '../../test/app'
import { DamagedAgainError } from '../data/db'
import { callbackUrl, safePath } from '../lib/paths'
import { slugOf } from './CreateCompany'

const heading = (name: string | RegExp) => screen.findByRole('heading', { name })
const body = (error_code: string) => ({ error_code, msg: 'raw text from the server' })

async function signedOut(path = '/') {
  const app = await setupApp()
  await app.client.start()
  return { ...app, ...app.open(path) }
}

describe('signing in', () => {
  it('works with a password, and goes where the person wanted to go', async () => {
    const { user, at, backend } = await signedOut('/new-company')
    await heading('Sign in to Graphbrain')
    expect(at.path).toBe('/sign-in?next=%2Fnew-company')
    await user.type(screen.getByLabelText('Email'), 'ann@example.com')
    await user.type(screen.getByLabelText('Password'), 'secret{Enter}')
    await heading('Create your company')
    expect(at.path).toBe('/new-company')
    expect(backend.authBodies[0]).toEqual({ email: 'ann@example.com', password: 'secret' })
  })

  it('says what is wrong, before and after asking the server', async () => {
    const { user, backend } = await signedOut('/sign-in')
    await user.click(await screen.findByRole('button', { name: 'Sign in' }))
    expect(screen.getByText('Enter your email address.')).toBeTruthy()
    expect(screen.getByText('Enter your password.')).toBeTruthy()
    expect(backend.calls).toEqual([])
    backend.refresh = () => ({ status: 400, body: body('invalid_credentials') })
    await user.type(screen.getByLabelText('Email'), 'ann@example.com')
    await user.type(screen.getByLabelText('Password'), 'wrong{Enter}')
    expect(await screen.findByText('The email address or password is not right.')).toBeTruthy()
    backend.refresh = () => 'offline'
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText(/cannot be reached/)).toBeTruthy()
  })

  it('works with a link by email', async () => {
    const { user, backend } = await signedOut('/sign-in?next=%2Finvite%2Ft')
    await user.type(await screen.findByLabelText('Email'), 'ann@example.com')
    await user.click(screen.getByRole('button', { name: /Email me a link/ }))
    await heading('Check your email')
    expect(backend.calls.at(-1)).toContain(encodeURIComponent(callbackUrl()))
  })

  it('finishes a link once, although the page is drawn again', async () => {
    const app = await setupApp()
    await app.client.start()
    await app.session.sendLink('ann@example.com', callbackUrl(), '/new-company')
    const { at } = app.open('/auth/callback?code=abc')
    await waitFor(() => expect(at.path).toBe('/new-company'))
    expect(app.backend.calls.filter((call) => call.includes('pkce'))).toHaveLength(1)
  })

  it.each([
    ['?error=access_denied&error_code=otp_expired&error_description=Call+555', /expired or was already used/],
    ['?error_code=other&error_description=Call+555', /not complete/],
    ['?code=from-another-browser', /in the browser or app where you asked for it/],
  ])('explains a link that does not work: %s', async (search, text) => {
    await signedOut(`/auth/callback${search}`)
    await heading('This link did not work')
    expect(screen.getByText(text)).toBeTruthy()
    expect(document.body.textContent).not.toContain('555')
  })

  it('cannot be tried offline, and says why', async () => {
    const { user, backend } = await signedOut('/sign-in')
    act(() => setOnline(false))
    await user.type(await screen.findByLabelText('Email'), 'ann@example.com')
    await user.type(screen.getByLabelText('Password'), 'secret{Enter}')
    expect(backend.calls).toEqual([])
    expect(screen.getByRole('button', { name: 'Sign in' }).getAttribute('aria-disabled')).toBe('true')
  })
})

describe('after 14 days without contact', () => {
  it('hides the data until the person signs in, and keeps the changes and the page', async () => {
    const app = await setupApp()
    await app.signIn()
    await app.receive(company())
    const { user, at } = app.open('/c/halden-works')
    await screen.findByRole('heading', { name: 'Home' })
    await act(async () => void (await addDepartment(app.db(), 'd1')))
    app.clock.now += 14 * 24 * 60 * 60 * 1000 + 1
    await act(() => app.client.check())
    await heading('Sign in to continue')
    expect(document.body.textContent).not.toContain('Halden Works')
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('ann@example.com')

    await user.type(screen.getByLabelText('Password'), 'secret{Enter}')
    await screen.findByRole('heading', { name: 'Home' })
    expect(at.path).toBe('/c/halden-works')
    expect(await queued(app.db())).toEqual(['d1'])
  })

  it('refuses somebody else', async () => {
    const app = await setupApp()
    await app.signIn()
    app.clock.now += 15 * 24 * 60 * 60 * 1000
    await app.client.check()
    const { user } = app.open()
    app.backend.refresh = () => ({ status: 200, body: grant('bob') })
    await user.type(await screen.findByLabelText('Password'), 'secret{Enter}')
    expect(await screen.findByText(/ann@example.com is still signed in on this device/)).toBeTruthy()
  })
})

it('promises nothing about a sign-in record that cannot be read', async () => {
  const app = await setupApp()
  app.storage.setItem('graphbrain.account', '{')
  await app.client.start()
  const { user } = app.open('/')
  await heading('Sign in again')
  expect(screen.getByText(/may bring your data back/)).toBeTruthy()
  await user.type(screen.getByLabelText('Email'), 'ann@example.com')
  await user.type(screen.getByLabelText('Password'), 'secret{Enter}')
  expect(await screen.findByText(/did not repair/)).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Remove the data on this device' }))
  expect(await screen.findByText(/could not check whether/)).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Sign out and delete' }))
  await heading('Sign in to Graphbrain')
})

it('lets the person try again when the database does not open', async () => {
  const app = await setupApp()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  app.client.state.set({ phase: 'failed', userId: 'ann', error: new Error('in use') })
  app.client.retry = vi.fn(async () => {})
  const { user } = app.open('/')
  await heading('Your data on this device did not open')
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(app.client.retry).toHaveBeenCalled()
  log.mockRestore()
})

it('says so when the database was damaged again and again', async () => {
  const app = await setupApp()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  app.client.state.set({ phase: 'failed', userId: 'ann', error: new DamagedAgainError() })
  app.open('/')
  await heading('Your data on this device keeps getting damaged')
  expect(screen.queryByText(/Nothing was deleted/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  log.mockRestore()
})

describe('when the session ended before a company is on this device', () => {
  async function ended(path: string, prepare?: (app: Awaited<ReturnType<typeof setupApp>>) => void) {
    const app = await setupApp()
    await app.signIn()
    await app.session.requireSignIn('ann', await app.session.accessToken('ann'))
    await waitFor(() => expect(app.client.state.get()).toMatchObject({ signInNeeded: true }))
    prepare?.(app)
    return { ...app, ...app.open(path) }
  }

  it.each([
    ['/', '/sign-in'],
    ['/c/halden-works/people/p1', '/sign-in?next=%2Fc%2Fhalden-works%2Fpeople%2Fp1'],
    ['/opening/o1', '/sign-in?next=%2Fopening%2Fo1'],
    ['/new-company', '/sign-in?next=%2Fnew-company'],
  ])('%s leads to signing in', async (path, signIn) => {
    const { user, at } = await ended(path)
    await user.click(await screen.findByRole('link', { name: 'Sign in' }))
    expect(at.path).toBe(signIn)
    await user.type(screen.getByLabelText('Password'), 'secret{Enter}')
    await waitFor(() => expect(at.path).toBe(path))
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull()
  })

  it('an invitation leads to signing in, and back', async () => {
    const { user, at } = await ended('/invite/tok', ({ backend }) => {
      backend.api = () => ({
        status: 200,
        body: { orgName: 'Pelham Studio', email: 'ann@example.com', role: 'admin', state: 'pending' },
      })
    })
    await user.click(await screen.findByRole('link', { name: 'Sign in' }))
    expect(at.path).toBe('/sign-in?next=%2Finvite%2Ftok')
    await user.type(screen.getByLabelText('Password'), 'secret{Enter}')
    await screen.findByRole('button', { name: 'Join Pelham Studio' })
  })
})

describe('after signing out', () => {
  it.each([
    ['/c/halden-works/people', '/sign-in'],
    ['/invite/tok', '/invite/tok'],
  ])('%s leads to %s, so that the next person does not land there', async (path, after) => {
    const app = await setupApp()
    await app.signIn()
    await app.receive(company())
    const { at } = app.open(path)
    await waitFor(() => expect(at.path).toBe(path))
    await act(async () => void (await app.client.signOut({ discardPending: true })))
    await waitFor(() => expect(app.client.state.get().phase).toBe('signed_out'))
    await waitFor(() => expect(at.path).toBe(after))
  })

  it.each([
    ['bob', '/'],
    ['ann', '/c/halden-works/people'],
  ])('leads %s to %s when another tab did both, and this one never saw it', async (next, after) => {
    const app = await setupApp()
    await app.signIn()
    await app.receive(company())
    const { at } = app.open('/c/halden-works/people')
    await screen.findByRole('grid', { name: 'People' })
    await app.client.stop()
    const phases: string[] = []
    app.client.state.subscribe(() => phases.push(app.client.state.get().phase))
    await app.session.clear()
    await app.session.adopt(grant(next))
    await act(async () => void (await app.client.start()))
    await waitFor(() => expect(app.client.state.get()).toMatchObject({ phase: 'open', userId: next }))
    expect(phases).not.toContain('signed_out')
    await waitFor(() => expect(at.path).toBe(after))
  })

  it('forgets where a sign-in would have led', async () => {
    const app = await setupApp()
    await app.signIn()
    await app.session.requireSignIn('ann', await app.session.accessToken('ann'))
    await waitFor(() => expect(app.client.state.get()).toMatchObject({ signInNeeded: true }))
    const { at, user } = app.open('/sign-in?next=%2Fc%2Fhalden-works')
    await heading('Sign in again')
    await act(async () => void (await app.client.signOut({ discardPending: true })))
    await waitFor(() => expect(at.path).toBe('/sign-in'))
    await user.click(screen.getByRole('link', { name: 'Create an account' }))
    expect(at.path).toBe('/sign-up')
  })
})

describe('signing up', () => {
  it('checks the fields, and then goes on', async () => {
    const { user, backend } = await signedOut('/sign-up')
    await user.type(await screen.findByLabelText('Full name'), '   ')
    await user.type(screen.getByLabelText('Password'), 'short{Enter}')
    expect(screen.getByText('Enter a name.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByLabelText('Full name'))
    expect(screen.getByText('Use at least 8 characters.')).toBeTruthy()
    expect(backend.calls).toEqual([])
    await user.type(screen.getByLabelText('Full name'), 'Ann Lee')
    await user.type(screen.getByLabelText('Email'), 'ann@example.com')
    await user.type(screen.getByLabelText('Password'), 'er now{Enter}')
    await waitFor(() => expect(screen.queryByLabelText('Full name')).toBeNull())
    expect(backend.authBodies[0]).toMatchObject({ data: { full_name: 'Ann Lee' }, password: 'shorter now' })
  })

  it('asks to open the email when the address has to be confirmed', async () => {
    const { user, backend } = await signedOut('/sign-up')
    backend.signup = () => ({ status: 200, body: { id: 'ann' } })
    await user.type(await screen.findByLabelText('Full name'), 'Ann Lee')
    await user.type(screen.getByLabelText('Email'), 'ann@example.com')
    await user.type(screen.getByLabelText('Password'), 'long enough{Enter}')
    await heading('Check your email')
  })
})

describe('an invitation', () => {
  const invitation = (state = 'pending', email = 'ann@example.com') => ({
    status: 200,
    body: { orgName: 'Pelham Studio', email, role: 'admin', state },
  })
  const refusal = (status: number, code: string) => ({ status, body: { code, message: `raw ${code}` } })

  it.each([
    ['expired', invitation('expired'), 'This invitation has expired'],
    ['withdrawn', invitation('revoked'), 'This invitation was withdrawn'],
    ['used', invitation('accepted'), 'This invitation was already used'],
    ['unknown', refusal(404, 'invalid_invite'), 'This invitation link is not valid'],
    ['open', invitation(), 'Join Pelham Studio'],
  ])('that is %s has its own message', async (_, answer, title) => {
    const app = await setupApp()
    app.backend.api = () => answer
    await app.client.start()
    app.open('/invite/tok')
    await heading(title)
    expect(app.backend.requests[0]).toMatchObject({ method: 'GET', path: '/invitations/tok', token: null })
  })

  it('leads a new person through signing up and back', async () => {
    const app = await setupApp()
    app.backend.api = () => invitation()
    await app.client.start()
    const { user, at } = app.open('/invite/tok')
    await user.click(await screen.findByRole('link', { name: 'Create an account' }))
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('ann@example.com')
    await user.type(screen.getByLabelText('Full name'), 'Ann Lee')
    await user.type(screen.getByLabelText('Password'), 'long enough{Enter}')
    await screen.findByRole('button', { name: 'Join Pelham Studio' })
    expect(at.path).toBe('/invite/tok')
  })

  it('is accepted, whatever the capitals in the address, and opens the company', async () => {
    const app = await setupApp()
    await app.signIn()
    app.backend.api = ({ method }) =>
      method === 'GET' ? invitation('pending', 'Ann@Example.com') : { status: 200, body: { orgId: 'o1' } }
    const { user, at } = app.open('/invite/tok')
    await user.click(await screen.findByRole('button', { name: 'Join Pelham Studio' }))
    await waitFor(() => expect(at.path).toBe('/opening/o1'))
    await act(() => app.receive(company('member', 'o1', 'Pelham Studio', 'pelham')))
    await waitFor(() => expect(at.path).toBe('/c/pelham'))
  })

  it('for somebody else cannot be accepted', async () => {
    const app = await setupApp()
    await app.signIn()
    app.backend.api = () => invitation('pending', 'sara@example.com')
    app.open('/invite/tok')
    await heading('This invitation is for someone else')
    expect(screen.queryByRole('button', { name: /Join/ })).toBeNull()
  })

  it.each([
    [refusal(410, 'revoked'), 'This invitation was withdrawn'],
    [refusal(403, 'email_unverified'), 'raw email_unverified'],
  ])('that is refused on accepting says why', async (answer, text) => {
    const app = await setupApp()
    await app.signIn()
    app.backend.api = ({ method }) => (method === 'GET' ? invitation() : answer)
    const { user } = app.open('/invite/tok')
    await user.click(await screen.findByRole('button', { name: 'Join Pelham Studio' }))
    expect(await screen.findByText(text)).toBeTruthy()
  })

  it('waits for a connection', async () => {
    const app = await setupApp()
    app.backend.api = () => invitation()
    await app.client.start()
    setOnline(false)
    app.open('/invite/tok')
    await heading("You're offline")
    act(() => setOnline(true))
    await heading('Join Pelham Studio')
  })
})

describe('creating a company', () => {
  it('suggests an address, reports one that is taken, and keeps the id for the next try', async () => {
    const app = await setupApp()
    await app.signIn()
    const { user, at } = app.open('/new-company')
    await user.type(await screen.findByLabelText('Company name'), 'Café Ünal & Söhne')
    const address = screen.getByLabelText<HTMLInputElement>('Web address')
    expect(address.value).toBe('cafe-unal-sohne')
    await user.click(screen.getByRole('button', { name: 'Create company' }))
    expect(screen.getByText('Choose a currency.')).toBeTruthy()
    await user.selectOptions(screen.getByLabelText('Currency'), 'EUR')
    app.backend.api = () => ({ status: 409, body: { code: 'slug_taken', message: 'This address is taken.' } })
    await user.click(screen.getByRole('button', { name: 'Create company' }))
    expect(await screen.findByText('This address is taken.')).toBeTruthy()
    app.backend.api = () => ({ status: 201, body: {} })
    await user.type(address, '-2')
    await user.click(screen.getByRole('button', { name: 'Create company' }))
    await waitFor(() => expect(at.path).toMatch(/^\/opening\//))
    const [first, second] = app.backend.requests.map(({ body }) => body as Record<string, string>)
    expect(second).toMatchObject({ slug: 'cafe-unal-sohne-2', currency: 'EUR', name: 'Café Ünal & Söhne' })
    expect(second!.id).toBe(first!.id)
  })

  it.each([
    ["Sara's Bakery", 'saras-bakery'],
    ['  --  ', ''],
    ['x'.repeat(59) + ' y', 'x'.repeat(59)],
  ])('makes an address of "%s"', (name, slug) => expect(slugOf(name)).toBe(slug))
})

it.each([
  ['/invite/a?b=1', '/invite/a?b=1'],
  ['//evil.example/x', '/'],
  ['/\\evil.example', '/'],
  ['https://evil.example', '/'],
  [null, '/'],
  ['//', '/'],
  ['/.//evil.example', '/'],
  ['/a/..//evil.example', '/'],
  ['/%2e//evil.example', '/'],
])('takes %s only as a path of this app', (next, path) => expect(safePath(next)).toBe(path))
