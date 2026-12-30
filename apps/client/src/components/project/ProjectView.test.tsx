// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { setOnline, toast } from '../../../test/app'
import { projectApp, task, type Row } from '../../../test/projectApp'

const PATH = '/c/halden-works/p/WEB'
const lane = (name: string) => screen.getByRole('region', { name })
const cards = (name: string) => within(lane(name)).queryAllByRole('link').map((link) => link.textContent)
const card = (name: RegExp | string) => screen.findByRole('link', { name })
const focused = () => document.activeElement?.textContent
const label = (id: string, name: string): Row => [
  'project_labels',
  { id, org_id: 'o1', project_id: 'web', name, colour: 'brick', created_at: '2026-12-01T09:00:00.000Z' },
]
const labelled = (task_id: string, label_id: string): Row => [
  'task_labels',
  { id: `${task_id}-${label_id}`, org_id: 'o1', project_id: 'web', task_id, label_id },
]
const TASKS: Row[] = [
  task('t1', 'Fix login', { number: 1, position: 'A', assignee_membership_id: 'bob', priority: 'high' }),
  task('t2', 'Write help', { number: 2, position: 'B', assignee_membership_id: 'me-o1' }),
  task('t3', 'Ship it', { number: 3, status_id: 'web-doing' }),
  task('s1', 'Test the form', { number: 4, parent_id: 't1', status_id: 'web-done' }),
  task('s2', 'Ask Bob', { number: null, created_at: null, parent_id: 't1', assignee_membership_id: 'me-o1' }),
]
const board = (options: Parameters<typeof projectApp>[1] = {}, path = '/p/WEB') =>
  projectApp(path, { ...options, more: [...TASKS, ...(options.more ?? [])] })
const asManager = { on: 'manager', manages: 1 } as const

describe('the board', () => {
  it('has a column for each status, with its tasks in order and without subtasks', async () => {
    await board()
    await card(/Fix login/)
    expect([cards('To do'), cards('In progress'), cards('Done')]).toEqual([['Fix login', 'Write help'], ['Ship it'], []])
    expect(within(lane('Done')).getByText('Nothing here')).toBeTruthy()
    expect(screen.getByText('3 tasks')).toBeTruthy()
  })

  it('says everything about a card to a screen reader', async () => {
    await board({ more: [task('t9', 'Late one', { number: 9, due_date: '2020-01-08', position: 'Z' })] })
    expect(await card('WEB-1 Fix login. To do, High, Bob Ray')).toBeTruthy()
    expect(await card('WEB-9 Late one. To do, no assignee, due Jan 8, 2020, overdue')).toBeTruthy()
    expect(screen.getByText('1 of 2 subtasks finished')).toBeTruthy()
  })

  it('has tasks without a number, and two at the same position in the same order everywhere', async () => {
    await board({
      more: [
        task('b', 'Second', { position: 'C', number: null, created_at: null }),
        task('a', 'First', { position: 'C', number: 8 }),
      ],
    })
    expect(await card(/^New task Second/)).toBeTruthy()
    expect(cards('To do')).toEqual(['Fix login', 'Write help', 'First', 'Second'])
    expect(screen.getByText('Not uploaded yet')).toBeTruthy()
  })

  it('opens a task at its address, and keeps focus on the card', async () => {
    const { user, at } = await board()
    await user.click(await card(/Fix login/))
    expect(at.path).toBe(`${PATH}/t1`)
    expect((await card(/Fix login/)).getAttribute('aria-current')).toBe('true')
    expect(focused()).toBe('Fix login')
  })

  it('moves through the columns with the arrows, with one Tab stop', async () => {
    const { user, at } = await board()
    const first = await card(/Fix login/)
    expect(screen.getAllByRole('link').filter((one) => one.dataset.id && one.tabIndex === 0)).toEqual([first])
    first.focus()
    await user.keyboard('{ArrowDown}')
    expect(focused()).toBe('Write help')
    await user.keyboard('{ArrowDown}{ArrowRight}')
    expect(focused()).toBe('Ship it') // the end of a column, then the next one
    await user.keyboard('{ArrowRight}{ArrowLeft}')
    expect(focused()).toBe('Fix login') // the empty column was skipped
    await user.keyboard('{Enter}')
    expect(at.path).toBe(`${PATH}/t1`)
  })

  it('moves a card with Alt and the arrows, and keeps focus on it', async () => {
    const { user, stored } = await board(asManager)
    ;(await card(/Fix login/)).focus()
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    await waitFor(() => expect(cards('To do')).toEqual(['Write help', 'Fix login']))
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}')
    await waitFor(() => expect(cards('In progress')).toEqual(['Fix login', 'Ship it']))
    expect(focused()).toBe('Fix login')
    await stored("select status_id from tasks where id = 't1'", [{ status_id: 'web-doing' }])
  })

  it('does not move the card of somebody else, and says why', async () => {
    const { user, rows } = await board()
    ;(await card(/Fix login/)).focus()
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}')
    expect(await toast('Only Bob Ray or a project manager can change this.')).toBeTruthy()
    fireEvent.mouseDown(await card(/Ship it/), { clientX: 0, clientY: 0 })
    fireEvent.mouseMove(document, { clientX: 30, clientY: 0 })
    expect(await toast('Nobody is assigned yet. Pick it up to change it.')).toBeTruthy()
    expect(await rows('select id from ps_crud')).toEqual([])
  })

  it('takes changes from others while it is open', async () => {
    const { sync } = await board()
    await card(/Fix login/)
    await sync("update tasks set status_id = 'web-done' where id = 't1'")
    await waitFor(() => expect(cards('Done')).toEqual(['Fix login']))
  })

  it('marks a task with a change that was refused', async () => {
    const { bring } = await board()
    await card(/Fix login/)
    const ops = [{ op: 'PATCH', table: 'tasks', id: 't2', data: { title: 'Help' } }]
    await bring(['write_rejections', { id: 'r1', user_id: 'ann', org_id: 'o1', client_tx_id: 'x', reason_code: 'forbidden', message: 'No', payload: JSON.stringify({ ops }), created_at: '2026-12-01' }])
    expect(await within(lane('To do')).findByText('A change was not accepted')).toBeTruthy()
  })
})

describe('changing a task from the board', () => {
  it('has menus on the letters S, P and A, and gives focus back to the card', async () => {
    const { user, stored } = await board(asManager)
    ;(await card(/Fix login/)).focus()
    await user.keyboard('p')
    expect(document.activeElement).toBe(await screen.findByRole('menuitemradio', { name: 'High' }))
    await user.keyboard('{ArrowUp}{Enter}')
    await stored("select priority from tasks where id = 't1'", [{ priority: 'urgent' }])
    expect(focused()).toBe('Fix login')
    await user.keyboard('a')
    expect(screen.getAllByRole('menuitemradio').map((one) => one.textContent)).toEqual([
      expect.stringContaining('Ann Lee'),
      expect.stringContaining('Mia Stone'),
      expect.stringContaining('Bob Ray'),
      expect.stringContaining('Gus Vale'),
      'No one',
    ])
    await user.click(screen.getByRole('menuitemradio', { name: 'No one' }))
    await stored("select assignee_membership_id as who from tasks where id = 't1'", [{ who: null }])
    await user.keyboard('s')
    await user.click(await screen.findByRole('menuitemradio', { name: 'Done' }))
    await waitFor(() => expect(cards('Done')).toEqual(['Fix login']))
    await waitFor(() => expect(focused()).toBe('Fix login'))
  })

  it('lets a member pick up a task that nobody has', async () => {
    const { user, stored } = await board()
    await card(/Ship it/)
    await user.click(within(lane('In progress')).getByRole('button', { name: 'Assignee: no one' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Pick up this task' }))
    await stored("select assignee_membership_id as who from tasks where id = 't3'", [{ who: 'me-o1' }])
  })

  it('says why there is no menu', async () => {
    const { user } = await board()
    ;(await card(/Write help/)).focus()
    await user.keyboard('a')
    expect(await toast('Only a project manager can give your task to somebody else.')).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('adding tasks', () => {
  it('adds one after the other to a column by title, also offline', async () => {
    const { user, stored } = await board()
    await card(/Fix login/)
    setOnline(false)
    await user.click(screen.getByRole('button', { name: 'Add a task to In progress' }))
    const field = screen.getByRole('textbox', { name: 'Title of the new task' })
    expect(document.activeElement).toBe(field)
    await user.type(field, 'One{Enter}Two{Enter}{Enter}')
    await waitFor(() => expect(cards('In progress')).toEqual(['Ship it', 'One', 'Two']))
    await stored("select status_id, assignee_membership_id as who from tasks where title = 'One'", [{ status_id: 'web-doing', who: null }])
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Title of the new task' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a task to In progress' }))
  })

  it('keeps a title that cannot be used, and says why', async () => {
    const { user } = await board()
    await card(/Fix login/)
    await user.click(screen.getByRole('button', { name: 'Add a task to To do' }))
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Title of the new task' })
    fireEvent.change(field, { target: { value: 'x'.repeat(501) } })
    await user.type(field, '{Enter}')
    expect((await screen.findByRole('alert')).textContent).toBe('Use 500 characters or fewer.')
    expect(field.value).toHaveLength(501)
  })

  it('has a dialog for everything else, and opens what was made', async () => {
    const { user, stored, at } = await board(asManager)
    ;(await card(/Fix login/)).focus()
    await user.keyboard('c')
    const dialog = within(await screen.findByRole('dialog', { name: 'New task' }))
    expect(document.activeElement).toBe(dialog.getByLabelText('Title'))
    await user.click(dialog.getByRole('button', { name: 'Create task' }))
    expect(await dialog.findByText('Enter a title.')).toBeTruthy()
    await user.type(dialog.getByLabelText('Title'), 'Call the bank')
    // The choices are read when it opens.
    await dialog.findByRole('option', { name: 'In progress' })
    await dialog.findByRole('option', { name: 'Bob Ray' })
    await user.selectOptions(dialog.getByLabelText('Status'), 'In progress')
    await user.selectOptions(dialog.getByLabelText('Assignee'), 'Bob Ray')
    fireEvent.change(dialog.getByLabelText('Due date'), { target: { value: '2027-02-03' } })
    await user.type(dialog.getByLabelText('Title'), '{Enter}')
    await stored("select status_id, assignee_membership_id as who, due_date from tasks where title = 'Call the bank'", [
      { status_id: 'web-doing', who: 'bob', due_date: '2027-02-03' },
    ])
    await waitFor(() => expect(at.path).toMatch(/\/p\/WEB\/[0-9a-f-]{36}$/))
    expect(screen.queryByRole('dialog', { name: 'New task' })).toBeNull()
  })

  it('offers a member only no one and themselves', async () => {
    const { user } = await board()
    await card(/Fix login/)
    await user.click(screen.getByRole('button', { name: 'New task' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'New task' }))
    const options = () => within(dialog.getByLabelText('Assignee')).getAllByRole('option').map((one) => one.textContent)
    await waitFor(() => expect(options()).toEqual(['No one', 'Ann Lee (you)']))
    expect(dialog.getByText('A project manager can give it to others.')).toBeTruthy()
  })

  it('invites to write the first one', async () => {
    const { user } = await projectApp('/p/WEB')
    expect(await screen.findByRole('heading', { name: 'No tasks yet' })).toBeTruthy()
    await user.click(screen.getAllByRole('button', { name: 'New task' }).at(-1)!)
    expect(await screen.findByRole('dialog', { name: 'New task' })).toBeTruthy()
  })
})

describe('an archived project', () => {
  it('can be read, and nothing in it can be added or changed', async () => {
    const { user, sync } = await board(asManager)
    await card(/Fix login/)
    await sync("update projects set archived_at = '2026-12-02T00:00:00Z' where id = 'web'")
    await waitFor(() => expect(screen.getByRole('button', { name: 'New task' }).getAttribute('aria-disabled')).toBe('true'))
    for (const name of ['New task', 'Add a task to To do']) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-disabled')).toBe('true')
    }
    ;(await card(/Fix login/)).focus()
    await user.keyboard('c')
    expect(screen.queryByRole('dialog', { name: 'New task' })).toBeNull()
    await user.keyboard('s')
    expect(await toast('This project is archived. Nothing in it can change.')).toBeTruthy()
  })
})

describe('filters', () => {
  const more = [label('bug', 'Bug'), labelled('t2', 'bug')]
  it('leaves what matches, with a chip for each choice', async () => {
    const { user } = await board({ more })
    ;(await card(/Fix login/)).focus()
    await user.keyboard('f')
    const dialog = within(await screen.findByRole('dialog', { name: 'Filter tasks' }))
    expect(dialog.getAllByRole('group').map((one) => one.querySelector('legend')!.textContent)).toEqual([
      'Assignee',
      'Status',
      'Priority',
      'Label',
      'Due date',
    ])
    await user.click(dialog.getByRole('checkbox', { name: 'Bug' }))
    await waitFor(() => expect(cards('To do')).toEqual(['Write help']))
    expect(screen.getByText('1 of 3 tasks')).toBeTruthy()
    await user.click(dialog.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('button', { name: 'Filter, 1 on' })).toBe(document.activeElement)
    await user.click(screen.getByRole('button', { name: 'Remove filter Label Bug' }))
    await waitFor(() => expect(cards('To do')).toHaveLength(2))
  })

  it('says when nothing matches', async () => {
    const { user } = await board()
    await card(/Fix login/)
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Urgent' }))
    expect(await screen.findByRole('heading', { name: 'No task matches these filters' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(cards('To do')).toHaveLength(2))
  })

  it('gives way to a task that is opened from elsewhere', async () => {
    const { user } = await board({ more })
    await card(/Fix login/)
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Bug' }))
    await waitFor(() => expect(cards('To do')).toEqual(['Write help']))
    await user.click(screen.getByRole('button', { name: 'New task' }))
    await user.type(await screen.findByLabelText('Title'), 'Another{Enter}')
    await waitFor(() => expect(cards('To do')).toEqual(['Fix login', 'Write help', 'Another']))
  })

  it('says when a task that was added does not match', async () => {
    const { user } = await board({ more })
    await card(/Fix login/)
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Bug' }))
    await user.click(screen.getByRole('button', { name: 'Add a task to To do' }))
    await user.type(screen.getByRole('textbox', { name: 'Title of the new task' }), 'Hidden{Enter}')
    expect(await toast('Added, but the filters hide it')).toBeTruthy()
  })

  it('says nothing about one that does match', async () => {
    const { user } = await board()
    await card(/Fix login/)
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('checkbox', { name: 'No one' }))
    await waitFor(() => expect(cards('To do')).toEqual(['Fix login'])) // for one of its subtasks
    await user.click(screen.getByRole('button', { name: 'Add a task to To do' }))
    await user.type(screen.getByRole('textbox', { name: 'Title of the new task' }), 'Shown{Enter}')
    await waitFor(() => expect(cards('To do')).toEqual(['Fix login', 'Shown']))
    expect(screen.queryByText('Added, but the filters hide it')).toBeNull()
  })
})

describe('the list', () => {
  const open = async (options: Parameters<typeof projectApp>[1] = {}) => {
    const app = await board(options)
    await card(/Fix login/)
    await app.user.click(screen.getByRole('button', { name: 'List' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true'))
    return app
  }
  it('groups by status and nests subtasks', async () => {
    const { user } = await open()
    expect(cards('To do')).toEqual(['Fix login', 'Write help'])
    await user.click(screen.getByRole('button', { name: 'Show subtasks of WEB-1' }))
    expect(cards('To do')).toEqual(['Fix login', 'Test the form', 'Ask Bob', 'Write help'])
    await user.click(screen.getByRole('button', { name: 'To do' }))
    expect(cards('To do')).toEqual([])
  })

  it('unfolds with the arrows, and goes back to the task from a subtask', async () => {
    const { user } = await open()
    ;(await card(/Fix login/)).focus()
    await user.keyboard('{ArrowRight}{ArrowDown}{ArrowDown}')
    expect(focused()).toBe('Ask Bob')
    await user.keyboard('{ArrowLeft}')
    expect(focused()).toBe('Fix login')
    await user.keyboard('{ArrowLeft}')
    expect(cards('To do')).toEqual(['Fix login', 'Write help'])
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(focused()).toBe('Ship it') // through the groups
  })

  it('shows a subtask that is opened, and what only a subtask matches', async () => {
    const { user } = await open()
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Ann Lee' }))
    await waitFor(() => expect(cards('To do')).toEqual(['Fix login', 'Test the form', 'Ask Bob', 'Write help']))
  })

  it('is still chosen in the next project', async () => {
    await open()
    expect(localStorage.getItem('graphbrain.task-view')).toBe('list')
  })
})
