// @vitest-environment jsdom
import type { Role } from '@graphbrain/domain'
import { act, screen, waitFor, within } from '@testing-library/react'
import { expect, describe, it } from 'vitest'
import { company, person, setOnline, setupApp, toast } from '../../test/app'
import { queued } from '../../test/db'

type Row = [string, Record<string, string | null>]

async function open(path: string, role: Role = 'admin', more: Row[] = []) {
  const app = await setupApp()
  await app.signIn()
  await app.receive([
    ...company(role),
    person('p1', 'Sunniva Aldergate', 'Engineering Manager'),
    ['departments', { id: 'd1', org_id: 'o1', name: 'Design' }],
    ...more,
  ])
  const page = app.open(`/c/halden-works${path}`)
  return { ...app, ...page }
}

let n = 0
const event = (entity: string, entity_id: string, before: object | null, after: object | null, more = {}): Row => [
  'audit_events',
  {
    id: `e${(n += 1)}`,
    org_id: 'o1',
    actor_id: 'u-p1',
    action: before === null ? 'insert' : after === null ? 'delete' : 'update',
    entity,
    entity_id,
    before: before && JSON.stringify(before),
    after: after && JSON.stringify(after),
    at: `2026-12-${String(n).padStart(2, '0')}T10:00:00Z`,
    ...more,
  },
]

describe('who gets there', () => {
  it.each(['hr', 'finance', 'member', 'guest'] as const)('not %s', async (role) => {
    for (const path of ['/settings', '/settings/audit', '/settings/audit/e1']) {
      const { at } = await open(path, role, [event('orgs', 'o1', { name: 'A' }, { name: 'B' })])
      await screen.findByRole('heading', { name: 'Home' })
      expect(at.path).toBe('/c/halden-works')
      expect(screen.queryByRole('link', { name: 'Audit log' })).toBeNull()
      document.body.innerHTML = ''
    }
  })

  it('admins, from the sidebar', async () => {
    const { user, at } = await open('')
    await user.click(await screen.findByRole('link', { name: 'Settings' }))
    await user.click(await screen.findByRole('link', { name: 'Audit log' }))
    expect(at.path).toBe('/c/halden-works/settings/audit')
    expect(await screen.findByText('Nothing in the last 90 days')).toBeTruthy()
  })

  it('no longer somebody whose role changed meanwhile', async () => {
    const { at, db } = await open('/settings/audit', 'admin', [event('orgs', 'o1', { name: 'A' }, { name: 'B' })])
    await screen.findByRole('grid', { name: 'Audit log' })
    await act(async () => void (await db().execute("update memberships set role = 'member' where id = 'me-o1'")))
    await waitFor(() => expect(at.path).toBe('/c/halden-works'))
  })
})

describe('company settings', () => {
  it('are saved on this device when offline', async () => {
    const { user, db, saved } = await open('/settings')
    act(() => setOnline(false))
    const name = await screen.findByLabelText('Company name')
    await user.clear(name)
    await user.type(name, 'Halden Ltd')
    await user.selectOptions(screen.getByLabelText('Currency'), 'PKR')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await saved()
    expect(await toast('Saved on this device')).toBeTruthy()
    expect(await db().getAll('select name, currency, timezone from orgs')).toEqual([
      { name: 'Halden Ltd', currency: 'PKR', timezone: 'UTC' },
    ])
    expect(await queued(db())).toEqual(['o1', 'o1'])
    expect(await screen.findByText(/Changes are saved on this device/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('keep the form with what is wrong, and write nothing', async () => {
    const { user, db } = await open('/settings')
    const name = await screen.findByLabelText('Company name')
    await user.clear(name)
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Enter a name.')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(name))
    expect(await queued(db())).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect((name as HTMLInputElement).value).toBe('Halden Works')
  })

  it('follow what syncs, except in a field somebody is typing in', async () => {
    const { user, db } = await open('/settings')
    const name = await screen.findByLabelText<HTMLInputElement>('Company name')
    await user.type(name, '!')
    await act(async () => void (await db().execute("update orgs set name = 'Other', currency = 'EUR'")))
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Currency').value).toBe('EUR'))
    expect(name.value).toBe('Halden Works!')
  })
})

describe('the audit log', () => {
  it('quotes names, so that none reads like more of the entry', async () => {
    const fake = 'Design", Department archived, Lead set to "Eve'
    await open('/settings/audit', 'admin', [
      person('p4', 'Ann, Role changed from Member to Admin'),
      ['departments', { id: 'd2', org_id: 'o1', name: fake }],
      event('memberships', 'p1', { manager_membership_id: 'p4' }, { manager_membership_id: 'gone' }),
      event('departments', 'd1', { lead_membership_id: null }, { lead_membership_id: 'p4' }),
      event('departments', 'd1', { parent_id: null }, { parent_id: 'd2' }),
      event('department_members', 'x', null, { department_id: 'd2', membership_id: 'p1' }),
      event('departments', 'd1', { name: 'A “b” «c»' }, { name: fake }),
    ])
    await screen.findByRole('grid', { name: 'Audit log' })
    const safe = `"Design', Department archived, Lead set to 'Eve"`
    expect(rows().reverse()).toEqual([
      'Sunniva Aldergate Line manager changed from "Ann, Role changed from Member to Admin" to somebody or something no longer listed',
      'Design Lead set to "Ann, Role changed from Member to Admin"',
      `Design Moved into ${safe}`,
      `Sunniva Aldergate Added to ${safe}`,
      `Design Name changed from "A 'b' 'c'" to ${safe}`,
    ])
  })

  const rows = () =>
    screen.getAllByRole('row').slice(1).map((row) => row.querySelector('.audit-what')!.textContent)

  it('says in words who changed what, newest first', async () => {
    const m = { id: 'p1', full_name: 'Sunniva Aldergate', role: 'member', status: 'active', title: null }
    const link = { department_id: 'd1', membership_id: 'p1' }
    await open('/settings/audit', 'admin', [
      event('orgs', 'o1', null, { id: 'o1', name: 'Halden Works' }),
      event('memberships', 'p1', null, m),
      event('memberships', 'p1', m, { ...m, role: 'hr', title: 'Lead' }),
      event('memberships', 'p1', m, { ...m, status: 'deactivated' }),
      event('departments', 'd1', { name: 'Studio', parent_id: null }, { name: 'Design', parent_id: 'gone' }),
      event('department_members', 'x', null, link),
      event('department_members', 'x', link, null),
      event('invitations', 'i1', null, { email: 'new@example.com', role: 'guest' }),
      event('invitations', 'i1', { email: 'new@example.com', revoked_at: null }, { email: 'new@example.com', revoked_at: '2026-12-01T00:00:00Z' }),
      event('orgs', 'o1', { currency: 'USD' }, { currency: 'EUR', later: 'x' }, { actor_id: null }),
      event('departments', 'd1', { archived_at: null }, { archived_at: '2026-12-01T00:00:00Z' }, { actor_id: 'nobody' }),
    ])
    await screen.findByRole('grid', { name: 'Audit log' })
    expect(rows().reverse()).toEqual([
      'Halden Works Company created',
      'Sunniva Aldergate Joined as Member',
      'Sunniva Aldergate Role changed from Member to HR, Title set to "Lead"',
      'Sunniva Aldergate Deactivated',
      'Design Name changed from "Studio" to "Design", Moved into somebody or something no longer listed',
      'Sunniva Aldergate Added to "Design"',
      'Sunniva Aldergate Removed from "Design"',
      'new@example.com Invited as Guest',
      'new@example.com Invitation revoked',
      'Halden Works Currency changed from USD to EUR, later set to "x"',
      'Design Department archived',
    ])
    const by = screen.getAllByRole('row').slice(1).map((row) => row.querySelectorAll('td')[1]!.textContent)
    expect(by.slice(0, 3)).toEqual(['Somebody no longer listed', 'System', 'Sunniva Aldergate'])
  })

  it('opens an entry with the values before and after', async () => {
    const { user, at } = await open('/settings/audit', 'admin', [
      event('memberships', 'p1', { role: 'member' }, { role: 'hr' }, { id: 'one' }),
    ])
    await user.click(await screen.findByText(/Role changed/))
    const panel = within(await screen.findByRole('complementary', { name: 'Audit entry' }))
    expect(at.path).toBe('/c/halden-works/settings/audit/one')
    expect(panel.getByText('Role').parentElement!.textContent).toBe('RoleBefore: MemberAfter: HR')
    expect(panel.getByText('p1@example.com')).toBeTruthy()
    await user.click(panel.getByRole('button', { name: /Close/ }))
    expect(at.path).toBe('/c/halden-works/settings/audit')
  })

  it('survives an entry it cannot read, and shows no other company', async () => {
    await open('/settings/audit', 'admin', [
      event('memberships', 'p1', {}, {}, { before: '{', after: '7', at: 'soon' }),
      event('orgs', 'o2', null, { name: 'Elsewhere' }, { org_id: 'o2' }),
    ])
    await screen.findByRole('grid', { name: 'Audit log' })
    expect(rows()).toEqual(['Sunniva Aldergate Changed'])
  })

  it('shows the newest 200, then older ones', async () => {
    const many = Array.from({ length: 201 }, (_, i) =>
      event('orgs', 'o1', { name: 'a' }, { name: 'b' }, { at: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString() }),
    )
    const { user } = await open('/settings/audit', 'admin', many)
    await screen.findByRole('grid', { name: 'Audit log' })
    expect(rows()).toHaveLength(200)
    await user.click(screen.getByRole('button', { name: 'Show older entries' }))
    await waitFor(() => expect(rows()).toHaveLength(201))
    expect(screen.queryByRole('button', { name: 'Show older entries' })).toBeNull()
  })
})
