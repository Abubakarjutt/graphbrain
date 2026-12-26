// @vitest-environment jsdom
import type { Role } from '@graphbrain/domain'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { company, person, setOnline, setupApp, toast } from '../../test/app'

type Row = [string, Record<string, string | null>]
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
const department = (id: string, name: string, more: Record<string, string> = {}): Row => [
  'departments',
  { id, org_id: 'o1', name, ...more },
]
const link = (membership_id: string, department_id: string): Row => [
  'department_members',
  { id: `${membership_id}-${department_id}`, org_id: 'o1', membership_id, department_id },
]
const invitation = (id: string, email: string, more: Record<string, string> = {}): Row => [
  'invitations',
  { id, org_id: 'o1', email, role: 'member', expires_at: inDays(2.5), ...more },
]

async function people(role: Role = 'admin', path = '', more: Row[] = []) {
  const app = await setupApp()
  await app.signIn()
  const boss = person('p1', 'Sunniva Aldergate', 'Engineering Manager')
  const report = person('p2', 'Philippa Dunn', 'QA Engineer')
  await app.receive([
    ...company(role),
    ['profiles', { id: 'ann', full_name: 'Ann Lee', timezone: 'America/New_York' }],
    [boss[0], { ...boss[1], role: 'admin' }],
    [report[0], { ...report[1], manager_membership_id: 'p1' }],
    person('p3', 'Barnaby Ostrowe', 'Account Executive', 'deactivated'),
    department('d1', 'Design'),
    department('d2', 'Sales'),
    department('d9', 'Closed', { archived_at: '2026-01-01T00:00:00Z' }),
    link('p1', 'd1'),
    link('p1', 'd9'),
    link('p2', 'd2'),
    invitation('i1', 'new@example.com', { department_id: 'd2' }),
    invitation('i2', 'late@example.com', { expires_at: inDays(-1) }),
    ...more,
  ])
  const page = app.open(`/c/halden-works/people${path}`)
  await screen.findByRole('grid', { name: 'People' })
  return { ...app, ...page }
}
const names = () => screen.queryAllByRole('row').slice(1).map((row) => row.querySelector('b')!.textContent)
const panel = () => within(screen.getByRole('complementary', { name: 'Person details' }))
const button = (name: string | RegExp) => panel().queryByRole('button', { name })

describe('the list', () => {
  it('has the active people, with their department and line manager', async () => {
    await people()
    expect(names()).toEqual(['Ann Lee', 'Philippa Dunn', 'Sunniva Aldergate'])
    expect(screen.getByRole('row', { name: /Philippa/ }).textContent).toMatch(/Sales.*Sunniva Aldergate.*Member/)
    expect(screen.getByRole('row', { name: /Sunniva Aldergate.*Admin/ }).textContent).not.toMatch(/Closed|\+1/)
  })

  it('filters by department and role, and says when nobody matches', async () => {
    const { user } = await people()
    await user.keyboard('f')
    const choices = within(screen.getByRole('dialog', { name: 'Filter people' }))
    await user.click(choices.getByRole('checkbox', { name: /Sales/ }))
    expect(names()).toEqual(['Philippa Dunn'])
    await user.click(choices.getByRole('checkbox', { name: /Admin/ }))
    expect(screen.getByText('No one matches these filters')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Remove filter Department Sales' }))
    expect(names()).toEqual(['Ann Lee', 'Sunniva Aldergate'])
    await user.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(names()).toHaveLength(3)
  })

  it('shows open invitations to HR, without expired ones', async () => {
    const { user } = await people('hr')
    await user.click(screen.getByRole('button', { name: /^Invited/ }))
    expect(names()).toEqual(['new@example.com'])
    expect(screen.getByText('3 days left')).toBeTruthy()
  })

  it('opens somebody who has left from their address, in the right tab', async () => {
    await people('admin', '/p3')
    expect(screen.getByRole('button', { name: /^Deactivated/ }).getAttribute('aria-pressed')).toBe('true')
    expect(panel().getByRole('heading', { name: 'Barnaby Ostrowe' })).toBeTruthy()
  }, 10_000)
})

describe('controls a role cannot use are absent', () => {
  it.each<[Role, { invite: boolean; edit: boolean; role: boolean; deactivate: boolean }]>([
    ['admin', { invite: true, edit: true, role: true, deactivate: true }],
    ['hr', { invite: true, edit: true, role: false, deactivate: true }],
    ['finance', { invite: false, edit: false, role: false, deactivate: false }],
    ['member', { invite: false, edit: false, role: false, deactivate: false }],
    ['guest', { invite: false, edit: false, role: false, deactivate: false }],
  ])('%s', async (role, may) => {
    const { user, at } = await people(role, '/p2')
    expect(Boolean(screen.queryByRole('button', { name: 'Invite people' }))).toBe(may.invite)
    expect(Boolean(screen.queryByRole('button', { name: /^Invited/ }))).toBe(may.invite)
    expect(Boolean(button('Edit'))).toBe(may.edit)
    expect(Boolean(button('Change role'))).toBe(may.role)
    expect(Boolean(button('Deactivate'))).toBe(may.deactivate)
    if (!may.edit) {
      await user.keyboard('ei')
      expect(screen.queryByRole('textbox')).toBeNull()
    }
    // Everybody edits their own profile, but only some their title.
    await user.click(screen.getByRole('row', { name: /Ann Lee/ }))
    await waitFor(() => expect(at.path).toContain('/me-o1'))
    expect(button('Deactivate')).toBeNull()
    await user.click(button('Edit')!)
    expect(panel().getByLabelText('Full name')).toBeTruthy()
    expect(Boolean(panel().queryByLabelText('Title'))).toBe(may.edit)
    expect(Boolean(panel().queryByLabelText('Reports to'))).toBe(may.edit)
  })

  it('HR sees why it cannot deactivate an admin', async () => {
    await people('hr', '/p1')
    expect(button('Deactivate')!.getAttribute('aria-disabled')).toBe('true')
    expect(panel().getAllByText('Only an admin can deactivate an admin.').length).toBeGreaterThan(0)
  })
})

describe('editing offline', () => {
  it('saves here at once, and shows what is not uploaded yet', async () => {
    const { user, db, saved } = await people('hr', '/p2')
    act(() => setOnline(false))
    await user.keyboard('e')
    const title = panel().getByLabelText('Title')
    expect(document.activeElement).toBe(title)
    await user.clear(title)
    await user.type(title, 'QA Lead')
    // Nobody can report to themselves.
    expect(within(panel().getByLabelText('Reports to')).queryByRole('option', { name: 'Philippa Dunn' })).toBeNull()
    await user.selectOptions(panel().getByLabelText('Reports to'), 'Ann Lee')
    await user.click(panel().getByRole('button', { name: 'Remove Sales' }))
    await user.selectOptions(panel().getByLabelText('Departments'), 'Design')
    await user.click(button('Save')!)
    await saved()
    expect(await toast('Saved on this device')).toBeTruthy()
    expect(await panel().findByText(/Changes are saved on this device/)).toBeTruthy()
    // The first of the writes marks the row, before the list has read the others.
    await waitFor(() =>
      expect(screen.getByRole('row', { name: /Philippa/ }).textContent).toMatch(
        /Not uploaded yet.*QA Lead.*Design.*Ann Lee/,
      ),
    )
    expect(await db().getAll("select data ->> 'op' as op, data ->> 'type' as type from ps_crud order by id")).toEqual([
      { op: 'PATCH', type: 'memberships' },
      { op: 'PATCH', type: 'memberships' },
      { op: 'PUT', type: 'department_members' },
      { op: 'DELETE', type: 'department_members' },
    ])
  })

  it('lists what waits in the sync status', async () => {
    const { user } = await people('hr', '/p2')
    const { syncStateStore } = await import('../data/status')
    act(() => syncStateStore.set({ kind: 'offline', pending: 1 }))
    await user.click(button('Edit')!)
    await user.type(panel().getByLabelText('Title'), ' II')
    await user.keyboard('{Enter}')
    await toast('Saved on this device')
    await user.click(screen.getByRole('button', { name: /^Offline/ }))
    const details = within(screen.getByRole('dialog', { name: 'Sync status' }))
    expect((await details.findByText('Philippa Dunn')).closest('li')!.textContent).toContain('Title changed')
  })

  it('keeps the form open with what is wrong, and writes nothing', async () => {
    const { user, db } = await people('member', '/me-o1')
    await user.click(button('Edit')!)
    await user.clear(panel().getByLabelText('Full name'))
    await user.click(button('Save')!)
    expect(await panel().findByText('Enter a name.')).toBeTruthy()
    expect(document.activeElement).toBe(panel().getByLabelText('Full name'))
    expect(await db().getAll('select id from ps_crud')).toEqual([])
  })

  it('shows your own new name everywhere at once', async () => {
    const { user } = await people('member', '/me-o1')
    act(() => setOnline(false))
    await user.click(button('Edit')!)
    await user.type(panel().getByLabelText('Full name'), ' Low')
    await user.keyboard('{Enter}')
    expect(await panel().findByRole('heading', { name: 'Ann Lee Low' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Ann Lee Low' })).toBeTruthy()
    expect(names()).toContain('Ann Lee Low')
  })

  it('leaves what needs a connection in place, and says so', async () => {
    const { user, backend } = await people('admin', '/p2')
    act(() => setOnline(false))
    const role = button('Change role')!
    expect(role.getAttribute('aria-disabled')).toBe('true')
    await user.click(role)
    await user.click(screen.getByRole('button', { name: 'Invite people' }))
    expect(document.querySelector('dialog')).toBeNull()
    expect(panel().getByText(/need a connection. Editing works offline/)).toBeTruthy()
    await user.click(button('Edit')!)
    expect(backend.requests).toEqual([])
  })
})

it('shows what the server refused, and why, until it is dismissed', async () => {
  const { user, db } = await people('hr', '/p2', [
    [
      'write_rejections',
      {
        id: 'r1',
        user_id: 'ann',
        message: 'This would make a loop.',
        payload: JSON.stringify({
          ops: [{ op: 'PATCH', table: 'memberships', id: 'p2', data: { manager_membership_id: 'p1' } }],
        }),
      },
    ],
  ])
  const text = 'Line manager not changed to Sunniva Aldergate.'
  const note = (await panel().findByText(text)).closest('.panel-note') as HTMLElement
  expect(note.textContent).toContain('This would make a loop.')
  await user.click(within(note).getByRole('button', { name: 'Dismiss' }))
  await waitFor(() => expect(panel().queryByText(text)).toBeNull())
  expect(await db().get("select dismissed_at is not null as gone from write_rejections where id = 'r1'")).toEqual({ gone: 1 })
})

it('says what was typed in each refused change', async () => {
  const refusal = (id: string, op: object): Row => [
    'write_rejections',
    { id, user_id: 'ann', message: `Reason ${id}.`, created_at: `2026-01-0${id}`, payload: JSON.stringify({ ops: [op] }) },
  ]
  const patch = (table: string, id: string, data: object) => ({ op: 'PATCH', table, id, data })
  const added = { department_id: 'new', membership_id: 'p2' }
  const { user } = await people('hr', '', [
    refusal('1', patch('memberships', 'p2', { title: 'QA Lead', manager_membership_id: 'hidden' })),
    refusal('2', patch('memberships', 'p2', { title: null, manager_membership_id: null })),
    refusal('3', patch('profiles', 'ann', { full_name: 'Ann Low', timezone: 'America/New_York', avatar_path: 'x' })),
    refusal('4', patch('departments', 'd1', { name: 'Studio', parent_id: 'd2', lead_membership_id: 'p1' })),
    refusal('5', patch('departments', 'd1', { parent_id: null, lead_membership_id: null })),
    refusal('6', { op: 'PUT', table: 'departments', id: 'new', data: { name: 'Research', org_id: 'o1' } }),
    refusal('7', { op: 'PUT', table: 'department_members', id: 'x', data: added }),
    refusal('8', { op: 'DELETE', table: 'department_members', id: 'p2-d2' }),
  ])
  const { syncStateStore } = await import('../data/status')
  act(() => syncStateStore.set({ kind: 'attention', count: 8 }))
  await user.click(screen.getByRole('button', { name: 'Needs attention' }))
  const details = within(screen.getByRole('dialog', { name: 'Sync status' }))
  await details.findByText('Research')
  const items = details.getAllByRole('listitem').map((item) => [
    item.querySelector('b')!.textContent,
    item.querySelector('.changes-what')?.textContent,
  ])
  expect(items.reverse()).toEqual([
    ['Philippa Dunn', 'Title not changed to "QA Lead", Line manager not changed to somebody not shown to you'],
    ['Philippa Dunn', 'Title not removed, Line manager not removed'],
    ['Ann Lee', 'Name not changed to "Ann Low", Time zone not changed to "America/New York", Photo not changed'],
    ['Design', 'Name not changed to "Studio", Not moved into Sales, Lead not changed to Sunniva Aldergate'],
    ['Design', 'Not moved to the top level, Lead not removed'],
    ['Research', 'Department not created'],
    ['Philippa Dunn', 'Not added to Research'],
    ['Philippa Dunn', 'Not removed from Sales'],
  ])
})

it('tolerates a manager and departments a guest cannot see', async () => {
  await people('guest', '/p4', [
    ['memberships', { ...person('p4', 'Zoe Hart')[1], manager_membership_id: 'hidden' }],
    link('p4', 'hidden'),
  ])
  expect(panel().getByText('Not shown to you')).toBeTruthy()
  expect(panel().getByText('None')).toBeTruthy()
})

describe('what the server does', () => {
  it('sends invitations, and keeps those that failed', async () => {
    const { user, backend } = await people('hr')
    await user.keyboard('i')
    const dialog = within(await screen.findByRole('dialog', { name: 'Invite people' }))
    expect(within(dialog.getByLabelText('Role')).queryByRole('option', { name: 'Admin' })).toBeNull()
    const field = dialog.getByLabelText('Email addresses')
    await user.type(field, 'nobody')
    await user.click(dialog.getByRole('button', { name: 'Send invitation' }))
    expect(dialog.getByText(/isn't a full email address/)).toBeTruthy()
    await user.clear(field)
    await user.type(field, 'p1@example.com')
    await user.click(dialog.getByRole('button', { name: 'Send invitation' }))
    expect(dialog.getByText(/already in the company/)).toBeTruthy()
    expect(backend.requests).toEqual([])

    backend.api = ({ body }) =>
      (body as { email: string }).email === 'a@example.com'
        ? { status: 201, body: { id: 'n1', expiresAt: inDays(7) } }
        : { status: 502, body: { code: 'mail_failed', message: 'The email could not be sent.' } }
    await user.clear(field)
    await user.type(field, 'A@example.com, b@example.com')
    await user.selectOptions(dialog.getByLabelText('Department'), 'Design')
    await user.click(dialog.getByRole('button', { name: 'Send 2 invitations' }))
    expect(await dialog.findByText('1 sent. b@example.com: The email could not be sent.')).toBeTruthy()
    expect(dialog.getByLabelText<HTMLTextAreaElement>('Email addresses').value).toBe('b@example.com')
    expect(backend.requests[0]).toMatchObject({
      method: 'POST',
      path: '/orgs/o1/invitations',
      body: { email: 'a@example.com', role: 'member', departmentId: 'd1' },
    })
    await user.click(dialog.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('button', { name: /^Invited/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('stops sending invitations when asked, and reports once what went out', async () => {
    const { user, backend } = await people('hr')
    await user.keyboard('i')
    const dialog = within(await screen.findByRole('dialog', { name: 'Invite people' }))
    backend.api = () => {
      if (backend.requests.length === 2) dialog.getByRole('button', { name: /Cancel|Stop/ }).click()
      return { status: 201, body: { id: `n${backend.requests.length}`, expiresAt: inDays(7) } }
    }
    await user.type(dialog.getByLabelText('Email addresses'), 'a@example.com b@example.com c@example.com d@example.com')
    await user.click(dialog.getByRole('button', { name: 'Send 4 invitations' }))
    expect(await toast('2 invitations sent')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(backend.requests).toHaveLength(2)
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('sends no more invitations once the page is left', async () => {
    const { user, backend } = await people('hr')
    await user.keyboard('i')
    const dialog = within(await screen.findByRole('dialog', { name: 'Invite people' }))
    backend.api = () => {
      cleanup()
      return { status: 201, body: { id: 'n1', expiresAt: inDays(7) } }
    }
    await user.type(dialog.getByLabelText('Email addresses'), 'a@example.com b@example.com')
    await user.click(dialog.getByRole('button', { name: 'Send 2 invitations' }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(backend.requests).toHaveLength(1)
  })

  it('changes a role, and deactivates only after asking', async () => {
    const { user, backend } = await people('admin', '/p2')
    backend.api = () => ({ status: 204 })
    await user.click(button('Change role')!)
    let dialog = within(await screen.findByRole('dialog', { name: 'Change role' }))
    await user.selectOptions(dialog.getByLabelText('Role'), 'hr')
    await user.click(dialog.getByRole('button', { name: 'Change role' }))
    expect(await screen.findByText('Philippa Dunn is now HR')).toBeTruthy()
    await user.click(button('Deactivate')!)
    dialog = within(await screen.findByRole('dialog', { name: 'Deactivate Philippa Dunn?' }))
    await user.click(dialog.getByRole('button', { name: 'Deactivate' }))
    expect(await screen.findByText('Philippa Dunn deactivated')).toBeTruthy()
    expect(backend.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'PATCH /orgs/o1/members/p2/role',
      'POST /orgs/o1/members/p2/deactivate',
    ])
  })

  it('shows in the panel why an invitation was not revoked', async () => {
    const { user, backend, at } = await people('hr', '/i1')
    backend.api = () => ({ status: 409, body: { code: 'accepted', message: 'It was accepted already.' } })
    await user.click(button('Revoke')!)
    expect(await panel().findByText('It was accepted already.')).toBeTruthy()
    backend.api = () => ({ status: 204 })
    await user.click(button('Revoke')!)
    await waitFor(() => expect(at.path).toBe('/c/halden-works/people'))
  })

  it('sends an invitation again and revokes the old one', async () => {
    const { user, backend, at } = await people('hr', '/i1')
    backend.api = ({ method }) => (method === 'POST' ? { status: 201, body: { id: 'n1' } } : { status: 204 })
    await user.click(button('Send again')!)
    expect(await toast('Invitation sent again to new@example.com')).toBeTruthy()
    await waitFor(() => expect(at.path).toBe('/c/halden-works/people'))
    expect(backend.requests.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'POST /orgs/o1/invitations',
      'DELETE /orgs/o1/invitations/i1',
    ])
  })

  it('says that an invitation went out when only the old one was not revoked', async () => {
    const { user, backend, at } = await people('hr', '/i1')
    const refused = { status: 410, body: { code: 'already_accepted', message: 'It was used already.' } }
    backend.api = ({ method }) => (method === 'POST' ? { status: 201, body: { id: 'n1' } } : refused)
    await user.click(button('Send again')!)
    expect(await toast('Invitation sent again to new@example.com')).toBeTruthy()
    expect(
      await panel().findByText('The new invitation was sent, but the old one was not revoked. It was used already.'),
    ).toBeTruthy()
    expect(at.path).toBe('/c/halden-works/people/i1')
  })

  it('revokes nothing when the new invitation was not sent', async () => {
    const { user, backend } = await people('hr', '/i1')
    backend.api = () => ({ status: 503, body: { code: 'mail_failed', message: 'Not sent. Try again.' } })
    await user.click(button('Send again')!)
    expect(await panel().findByText('Not sent. Try again.')).toBeTruthy()
    expect(backend.requests).toHaveLength(1)
  })

  it('does not take the last admin away', async () => {
    const { user, db } = await people('admin', '/me-o1')
    await act(async () => void (await db().execute("update memberships set role = 'member' where id = 'p1'")))
    await user.click(button('Change role')!)
    expect(await screen.findByText(/Ann Lee is the only admin/)).toBeTruthy()
  })
})
