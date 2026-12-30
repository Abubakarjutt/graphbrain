// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { toast } from '../../test/app'
import { projectApp, task, type Row } from '../../test/projectApp'
import { addDays, endOfWeek, todayIn } from '../lib/days'

const mine = (id: string, title: string, more: Row[1] = {}) => task(id, title, { assignee_membership_id: 'me-o1', ...more })
const today = todayIn('America/New_York', Date.now()) // where Ann is
const later = addDays(endOfWeek(today), 1)
const groups = () =>
  screen.getAllByRole('region').flatMap((one) => {
    const heading = within(one).queryByRole('heading', { level: 2 })
    return heading ? [[heading.textContent, ...within(one).getAllByRole('link').map((link) => link.textContent)]] : []
  })
const row = (name: RegExp) => screen.findByRole('link', { name })
const focused = () => document.activeElement?.textContent

describe('my tasks', () => {
  it('has what is assigned to me and not finished, by when it is due', async () => {
    await projectApp('/my-tasks', {
      more: [
        mine('t1', 'Someday', { number: 1 }),
        mine('t2', 'Late', { number: 2, due_date: addDays(today, -3) }),
        mine('t3', 'Now', { number: 3, due_date: today }),
        mine('t4', 'Then', { number: 4, due_date: later }),
        mine('new', 'Offline', { number: null, created_at: null }),
        mine('t5', 'Finished', { number: 5, status_id: 'web-done' }),
        mine('t6', 'In the bin', { number: 6, deleted_at: '2026-12-02T00:00:00Z' }),
        mine('t7', 'Archived', { number: 7, project_id: 'old', status_id: 'old-todo' }),
        task('t8', 'Of Bob', { number: 8, assignee_membership_id: 'bob' }),
        mine('t9', 'Part', { number: 9, parent_id: 't8', priority: 'urgent' }),
      ],
    })
    await row(/Late/)
    // Every one of these is assigned to the viewer, so the row's words name them, not "no assignee".
    expect((await row(/Late/)).getAttribute('aria-label')).toContain('Ann Lee')
    expect(groups()).toEqual([
      ['Overdue', 'Late'],
      ['Today', 'Now'],
      ['Later', 'Then'],
      ['No date', 'Part', 'Someday', 'Offline'],
    ])
    expect(screen.getByText('in Of Bob')).toBeTruthy()
    expect(screen.getAllByText('Website').length).toBeGreaterThan(1) // the sidebar, and each row
    expect(screen.getByText('6 tasks')).toBeTruthy()
  })

  it('uses the days of the time zone in my profile', async () => {
    // These two are never on the same day.
    const [east, west] = [todayIn('Pacific/Kiritimati', Date.now()), todayIn('Pacific/Pago_Pago', Date.now())]
    expect(east > west).toBe(true)
    const { sync } = await projectApp('/my-tasks', { more: [mine('t1', 'When', { number: 1, due_date: west })] })
    await row(/When/)
    await sync("update memberships set timezone = 'Pacific/Kiritimati' where id = 'me-o1'")
    await waitFor(() => expect(groups()).toEqual([['Overdue', 'When']]))
    await sync("update memberships set timezone = 'Pacific/Pago_Pago' where id = 'me-o1'")
    await waitFor(() => expect(groups()).toEqual([['Today', 'When']]))
  })

  it('opens a task in its project', async () => {
    const { user, at } = await projectApp('/my-tasks', { more: [mine('t1', 'One', { number: 1 }), mine('t2', 'Two', { number: 2 })] })
    ;(await row(/One/)).focus()
    await user.keyboard('{ArrowDown}')
    expect(focused()).toBe('Two')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(at.path).toBe('/c/halden-works/p/WEB/t2'))
  })

  it('takes a finished task away, and brings it back with Undo', async () => {
    const { user, stored } = await projectApp('/my-tasks', { more: [mine('t1', 'One', { number: 1 }), mine('t2', 'Two', { number: 2 })] })
    ;(await row(/One/)).focus()
    await user.keyboard('s')
    await user.click(await screen.findByRole('menuitemradio', { name: 'Done' }))
    await waitFor(() => expect(groups()).toEqual([['No date', 'Two']]))
    await waitFor(() => expect(focused()).toBe('Two'))
    expect(await toast('WEB-1 is now Done')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    await stored("select status_id from tasks where id = 't1'", [{ status_id: 'web-todo' }])
    await waitFor(() => expect(groups()).toEqual([['No date', 'One', 'Two']]))
  })

  it('adds a task for me, and stays here', async () => {
    const { user, stored, at } = await projectApp('/my-tasks')
    expect(await screen.findByRole('heading', { name: 'Nothing is assigned to you' })).toBeTruthy()
    await user.keyboard('c')
    const dialog = within(await screen.findByRole('dialog', { name: 'New task' }))
    await waitFor(() => expect(dialog.getByLabelText<HTMLSelectElement>('Assignee').selectedOptions[0]!.textContent).toBe('Ann Lee (you)'))
    const projects = within(dialog.getByLabelText('Project')).getAllByRole('option')
    expect(projects.map((one) => one.textContent)).toEqual(['Website'])
    await user.type(dialog.getByLabelText('Title'), 'Mine{Enter}')
    await stored("select assignee_membership_id as who from tasks where title = 'Mine'", [{ who: 'me-o1' }])
    expect(await row(/Mine/)).toBeTruthy()
    expect(at.path).toBe('/c/halden-works/my-tasks')
  })

  it('has no way to add one for somebody without a project', async () => {
    await projectApp('/my-tasks', { on: null })
    await screen.findByRole('heading', { name: 'Nothing is assigned to you' })
    expect(screen.getByRole('button', { name: 'New task' }).getAttribute('aria-disabled')).toBe('true')
  })

  it('is in the sidebar', async () => {
    const { user, at } = await projectApp('')
    await user.click(await screen.findByRole('link', { name: 'My tasks' }))
    expect(at.path).toBe('/c/halden-works/my-tasks')
  })
})
